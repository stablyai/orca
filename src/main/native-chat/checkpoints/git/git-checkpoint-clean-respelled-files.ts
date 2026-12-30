import { lstat, opendir } from 'node:fs/promises'
import path from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { forEachFile } from './git-checkpoint-file-slices'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import type { SeededRestoreContext } from './git-checkpoint-restore-context'

const STAT_CONCURRENCY = 32

// Only the disk can confirm that two spellings name the same file.
function foldSpelling(relPath: string): string {
  return relPath.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD')
}

type Spellings = { candidates: string[]; checkpoint: string[] }

async function readNames(dir: string): Promise<Set<string>> {
  const names = new Set<string>()
  for await (const entry of await opendir(dir)) {
    names.add(entry.name)
  }
  return names
}

type IdentityChecks = {
  directories: Map<string, Promise<Set<string>>>
  linkCounts: Map<string, bigint>
}

async function fileIdentity(
  ctx: SeededRestoreContext,
  relPath: string,
  { directories, linkCounts }: IdentityChecks
) {
  const resolved = resolveContainedHostTarget(ctx.topTarget.cwd, relPath, ctx.wslDistro)
  if (!resolved) {
    return undefined
  }
  try {
    const { dev, ino, nlink } = await lstat(resolved.hostPath, { bigint: true })
    const file = `${dev}:${ino}`
    // A concurrent link or unlink can change how we identify the same directory entry.
    const previous = linkCounts.get(file)
    if (previous !== undefined && previous !== nlink) {
      return undefined
    }
    linkCounts.set(file, nlink)
    if (nlink <= 1n) {
      return file
    }
    // Hard links share an inode. Only distinct directory entries can be cleaned independently.
    const dir = path.dirname(resolved.hostPath)
    const parent = await lstat(dir, { bigint: true })
    if (!parent.isDirectory()) {
      return undefined
    }
    const key = `${parent.dev}:${parent.ino}`
    const names = directories.get(key) ?? readNames(dir)
    directories.set(key, names)
    const name = path.basename(resolved.hostPath)
    return (await names).has(name) ? `${file}:${key}:${name}` : undefined
  } catch (error) {
    // An unreadable alias may be the only copy. A missing checkpoint path cannot be one.
    return isDefinitiveAbsence(error) ? null : undefined
  }
}

// Git folds only ASCII case, so it calls checkpoint files untracked after a rename like état → État.
export async function keepRespelledCheckpointFiles(
  ctx: SeededRestoreContext,
  files: readonly string[],
  kept: Set<string>
): Promise<void> {
  // Allocate lists only for names also in the checkpoint. Most cleanup candidates are new.
  const groups = new Map<string, Spellings | null>()
  await forEachFile(files, (file) => {
    if (!kept.has(file)) {
      groups.set(foldSpelling(ctx.cwdPrefix + file), null)
    }
  })
  if (groups.size === 0) {
    return
  }
  const { oidByPath } = await ctx.readCheckpointBlobs()
  const matches: Spellings[] = []
  await forEachFile(oidByPath.keys(), (checkpointPath) => {
    const key = foldSpelling(checkpointPath)
    const group = groups.get(key)
    if (group === null) {
      const match: Spellings = { candidates: [], checkpoint: [checkpointPath] }
      groups.set(key, match)
      matches.push(match)
    } else {
      group?.checkpoint.push(checkpointPath)
    }
  })
  if (matches.length === 0) {
    return
  }
  await forEachFile(files, (file) => {
    if (!kept.has(file)) {
      groups.get(foldSpelling(ctx.cwdPrefix + file))?.candidates.push(file)
    }
  })
  // Several distinct names can fold together. Read each identity just once.
  const directories: IdentityChecks['directories'] = new Map()
  await mapWithConcurrency(matches, STAT_CONCURRENCY, async ({ checkpoint, candidates }) => {
    const checks: IdentityChecks = { directories, linkCounts: new Map() }
    const held = new Set<string | undefined>()
    for (const checkpointPath of checkpoint) {
      const id = await fileIdentity(ctx, checkpointPath, checks)
      if (id !== null) {
        held.add(id)
      }
    }
    for (const file of candidates) {
      const id = await fileIdentity(ctx, ctx.cwdPrefix + file, checks)
      if (id === undefined || held.has(undefined) || (id !== null && held.has(id))) {
        kept.add(file)
      }
    }
  })
}
