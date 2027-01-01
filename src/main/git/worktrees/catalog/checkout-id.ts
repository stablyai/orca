import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import {
  readGitAdminFile,
  type GitAdminReadOptions
} from '#shared/git/metadata/git-common-directory'
import { resolveGitMetadataPath } from '#shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import {
  doesLinkedWorktreeAdminMatchPath,
  hostPathKey,
  listWorktreeAdminDirs,
  readLinkedWorktreeAdmin
} from '#shared/git/worktrees/git-worktree-admin'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import {
  throwIfWslStopTripped,
  withWslStopTripwire
} from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import {
  isWslDistroRefusal,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { onLocalWorktreeScanGenerationForgotten } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { buildWorktreeAdminOptions } from './worktree-admin-options'
import { distroKeptStopped } from './worktree-stopped-distro'

const prefix = `${randomUUID()}:`
let counter = 0
type Registration = { gitDir: string; mtimeNs: bigint }
type Entry = {
  mark: string
  sinceStart: boolean
  record?: Registration
  createdAt?: number
  retry?: boolean
  retries?: number
}
type Catalog = {
  entries: Map<string, Entry>
  lastList: number
  scanned: boolean
  work: Promise<void>
}

const catalogs = new Map<string, Catalog>()
function catalogFor(repoPath: string): Catalog {
  const key = hostPathKey(repoPath)
  let catalog = catalogs.get(key)
  if (!catalog) {
    catalog = { entries: new Map(), lastList: -Infinity, scanned: false, work: Promise.resolve() }
    catalogs.set(key, catalog)
  }
  return catalog
}

function newEntry(sinceStart = false): Entry {
  return { mark: prefix + ++counter, sinceStart }
}

onLocalWorktreeScanGenerationForgotten((_repoId, repoPath) => {
  if (!repoPath) {
    return
  }
  const catalog = catalogs.get(hostPathKey(repoPath))
  if (!catalog) {
    return
  }
  catalog.entries.clear()
  for (const [key, value] of catalogs) {
    if (value === catalog) {
      catalogs.delete(key)
    }
  }
})

function inBackgroundSlot<T>(scopeKey: string, task: () => Promise<T>): Promise<T> {
  return withBackgroundWorktreeFsSlot(task, {
    priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
    scopeKey,
    boundStallReleases: true
  })
}

// Async readers hold the entry itself. Replacing it detaches all reads for the old mark.
async function remember(entry: Entry, gitDir: string): Promise<void> {
  throwIfWslStopTripped()
  const file = await stat(join(gitDir, 'commondir'), { bigint: true }).catch(() => null)
  if (file) {
    entry.record = { gitDir, mtimeNs: file.mtimeNs }
  }
}

async function scan(
  repoPath: string,
  catalog: Catalog,
  snapshot: Map<string, Entry>,
  options: GitAdminReadOptions
): Promise<void> {
  const { linkedDirs } = await inBackgroundSlot(repoPath, () =>
    listWorktreeAdminDirs(repoPath, options)
  )
  const unique = new Map<string, string | null>()
  for (const gitDir of linkedDirs) {
    if (!catalog.entries.size) {
      return
    }
    const record = await inBackgroundSlot(repoPath, () =>
      readLinkedWorktreeAdmin(gitDir, options)
    ).catch((error: unknown) => {
      if (isWslDistroRefusal(error)) {
        throw error
      }
      return null
    })
    if (record?.worktreePath) {
      const key = hostPathKey(record.worktreePath)
      unique.set(key, unique.has(key) ? null : gitDir)
    }
  }
  for (const [key, entry] of snapshot) {
    const gitDir = unique.get(key)
    // A pointer alone cannot disambiguate two registrations for the same path.
    if (gitDir === null) {
      snapshot.delete(key)
    }
    if (gitDir && catalog.entries.get(key) === entry && !entry.record) {
      await inBackgroundSlot(repoPath, () => remember(entry, gitDir))
    }
  }
}

function retryUnknown(entry: Entry): void {
  if (!entry.record && (entry.retries ?? 0) < 2) {
    entry.retry = true
    entry.retries = (entry.retries ?? 0) + 1
  }
}

function learn(
  catalog: Catalog,
  repoPath: string,
  options: GitWorktreeExecOptions,
  single?: { path: string; entry: Entry }
): void {
  const snapshot = single ? undefined : new Map(catalog.entries)
  const repoGuard = wslStopTripwireForPath(
    repoPath,
    routeLocalGitOptions({ cwd: repoPath, ...options }).wslDistro
  )
  const pathGuard = single && wslStopTripwireForPath(single.path)
  const guard = () => {
    repoGuard()
    pathGuard?.()
  }
  const run = async () => {
    throwIfWslStopTripped()
    if ((await distroKeptStopped(repoPath)) || (single && (await distroKeptStopped(single.path)))) {
      return
    }
    const { signal: _, ...background } = options
    const { adminOptions } = buildWorktreeAdminOptions(repoPath, background)
    if (snapshot) {
      return scan(repoPath, catalog, snapshot, {
        ...adminOptions,
        beforeTouch: throwIfWslStopTripped
      })
    }
    if (!single || catalog.entries.get(hostPathKey(single.path)) !== single.entry) {
      return
    }
    throwIfWslStopTripped()
    const text = await readGitAdminFile(join(single.path, '.git'))
    const pointer = text && parseGitdirMarkerPayload(text)
    const gitDir = pointer && resolveGitMetadataPath(single.path, pointer, adminOptions)
    if (!gitDir || (await distroKeptStopped(gitDir))) {
      return
    }
    throwIfWslStopTripped()
    if (await doesLinkedWorktreeAdminMatchPath(gitDir, single.path, adminOptions)) {
      await remember(single.entry, gitDir)
    }
  }
  catalog.work = catalog.work.then(async () => {
    try {
      await withWslStopTripwire(guard, () => (single ? inBackgroundSlot(repoPath, run) : run()))
    } catch {
      // A failed read leaves its entry unknown until a later list.
    } finally {
      if (single) {
        retryUnknown(single.entry)
      }
      snapshot?.forEach(retryUnknown)
    }
  })
}

export function withCheckoutIds(
  repoPath: string,
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions,
  startedAt: number
): GitWorktreeInfo[] {
  const main = worktrees.find((row) => row.isMainWorktree)?.path ?? repoPath
  const key = hostPathKey(main)
  const catalog = catalogs.get(key) ?? catalogFor(repoPath)
  const firstList = catalog.lastList === -Infinity
  const stale = startedAt < catalog.lastList
  if (!stale) {
    catalogs.set(key, catalog)
    catalogs.set(hostPathKey(repoPath), catalog)
    catalog.lastList = startedAt
  }
  const listed = new Set<string>()
  const rows = worktrees.map((row) => {
    if (row.isMainWorktree) {
      return row
    }
    const pathKey = hostPathKey(row.path)
    listed.add(pathKey)
    let entry = catalog.entries.get(pathKey)
    if (!stale && (!entry || entry.retry)) {
      entry ??= newEntry(firstList)
      catalog.entries.set(pathKey, entry)
      entry.retry = false
      if (catalog.scanned) {
        learn(catalog, main, options, { path: row.path, entry })
      }
    }
    return entry ? { ...row, checkoutId: entry.mark } : row
  })
  if (!stale) {
    for (const [path, entry] of catalog.entries) {
      if (!listed.has(path) && (entry.createdAt ?? 0) <= startedAt) {
        catalog.entries.delete(path)
      }
    }
    if (!catalog.scanned) {
      catalog.scanned = true
      if (listed.size) {
        learn(catalog, main, options)
      }
    }
  }
  return rows
}

export function recordCreatedWorktree(
  repoPath: string,
  worktreePath: string,
  gitDir: string,
  mtimeNs: bigint
): string {
  const catalog = catalogFor(repoPath)
  const key = hostPathKey(worktreePath)
  const previous = catalog.entries.get(key)
  const same =
    previous?.record &&
    hostPathKey(previous.record.gitDir) === hostPathKey(gitDir) &&
    previous.record.mtimeNs === mtimeNs
  const entry = {
    ...(same ? { mark: previous.mark, sinceStart: false } : newEntry()),
    record: { gitDir, mtimeNs },
    createdAt: performance.now()
  }
  catalog.entries.set(key, entry)
  return entry.mark
}

async function replaced(
  record: Registration,
  path: string,
  options: GitAdminReadOptions
): Promise<boolean> {
  throwIfWslStopTripped()
  if (!(await doesLinkedWorktreeAdminMatchPath(record.gitDir, path, options))) {
    return true
  }
  throwIfWslStopTripped()
  const file = await stat(join(record.gitDir, 'commondir'), { bigint: true }).catch(
    (error: unknown) => {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      return null
    }
  )
  return file?.mtimeNs !== record.mtimeNs
}

export async function verifyShownCheckout(
  repoPath: string,
  path: string,
  shown: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const catalog = catalogFor(repoPath)
  const key = hostPathKey(path)
  const entry = catalog.entries.get(key)
  const local = shown.startsWith(prefix)
  if (!entry || (local && entry.mark !== shown)) {
    return false
  }
  if (local || entry.sinceStart) {
    if (!entry.record) {
      return true
    }
    const { adminOptions } = buildWorktreeAdminOptions(repoPath, options)
    const changed = await withTimeout(replaced(entry.record, path, adminOptions), 3_000, false)
    throwIfWslStopTripped()
    if (catalog.entries.get(key) !== entry) {
      return false
    }
    if (!changed) {
      return true
    }
  }
  const renewed = newEntry()
  catalog.entries.set(key, renewed)
  learn(catalog, repoPath, options, { path, entry: renewed })
  return false
}

export function _waitForCheckoutIdLearningForTests(repoPath: string): Promise<void> {
  return catalogFor(repoPath).work
}
