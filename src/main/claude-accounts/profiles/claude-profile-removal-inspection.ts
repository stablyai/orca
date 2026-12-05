import { readdir } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ClaudeAccountRemovalInspection } from '../../../shared/agent-accounts/managed-account-types'
import { openDirectory } from '../../../shared/open-directory'
import { MERGE_PENDING_SUFFIX } from '../../filesystem/merged-directory-link'
import { describeClaudeProfile } from './claude-profile-paths'
import { ClaudeProfileSurfaceError } from './claude-profile-report'
import {
  collectReverseSharedTargets,
  isUnknownDirent,
  lstatOrNull,
  pathsContains,
  pathsOverlap,
  realpathOrNull,
  type ProfileRemovalArgs
} from './claude-profile-reverse-share'
import { CLAUDE_PROFILE_HISTORY_DIRS } from './setup/claude-profile-history'

const OWNED_DIRS: ReadonlySet<string> = new Set(CLAUDE_PROFILE_HISTORY_DIRS)
const HISTORY_MERGE_RE = /^history\.jsonl\.orca-profile-(?:merge|conflict)(?:-\d+)?$/

export type ProfileEntry = { name: string; path: string; stat: BigIntStats }

export {
  collectReverseSharedTargets,
  lstatOrNull,
  pathsContains,
  realpathOrNull,
  type ProfileRemovalArgs
}

export const isClaudeOwnedHistoryName = (name: string): boolean =>
  OWNED_DIRS.has(name) ||
  name.endsWith(MERGE_PENDING_SUFFIX) ||
  name === 'history.jsonl' ||
  HISTORY_MERGE_RE.test(name)

async function canonicalAsync(filePath: string): Promise<string> {
  const resolved = resolve(filePath)
  const real = await realpathOrNull(resolved)
  if (real) {
    return real
  }
  const parent = dirname(resolved)
  return parent === resolved ? resolved : join(await canonicalAsync(parent), basename(resolved))
}

export async function validatedClaudeProfileHomeAsync(
  args: ProfileRemovalArgs
): Promise<{ home: string; userHome: string }> {
  const userHome = args.userHome ?? homedir()
  const { home } = describeClaudeProfile(args.dataRoot, args.accountId, {
    executionHostId: 'local',
    runtime: 'host'
  })
  const suffix = relative(resolve(args.dataRoot), resolve(home))
  if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
    throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile escapes its root')
  }
  let cursor = resolve(args.dataRoot)
  for (const part of suffix.split(sep)) {
    cursor = join(cursor, part)
    if ((await lstatOrNull(cursor))?.isSymbolicLink()) {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile path contains a link')
    }
  }
  const homeReal = await canonicalAsync(home)
  const defaults = [
    join(userHome, '.claude'),
    join(userHome, '.config', 'claude'),
    ...(args.userConfigDir !== undefined ? [args.userConfigDir] : [])
  ]
  for (const candidate of defaults) {
    if (pathsOverlap(homeReal, await canonicalAsync(candidate))) {
      throw new ClaudeProfileSurfaceError(
        'invalid-profile',
        'Claude profile and default home must be separate directories'
      )
    }
  }
  return { home, userHome }
}

export async function listProfileEntries(
  dir: string,
  checkBudget?: () => void
): Promise<ProfileEntry[]> {
  checkBudget?.()
  const entries: ProfileEntry[] = []
  for (const name of await readdir(dir)) {
    checkBudget?.()
    const path = join(dir, name)
    const stat = await lstatOrNull(path)
    if (stat) {
      entries.push({ name, path, stat })
    }
  }
  return entries
}

export async function walkRegularFiles(
  roots: string[],
  onFile: (size: bigint) => boolean | void,
  checkBudget?: () => void,
  shouldSkip?: (entryPath: string) => boolean
): Promise<void> {
  const stack = [...roots]
  while (stack.length > 0) {
    checkBudget?.()
    const current = stack.pop()!
    const handle = await openDirectory(current)
    try {
      for await (const d of handle) {
        checkBudget?.()
        const entryPath = join(current, d.name)
        if (d.isSymbolicLink() || shouldSkip?.(entryPath)) {
          continue
        }
        if (d.isDirectory()) {
          if (process.platform !== 'win32' || !(await lstatOrNull(entryPath))?.isSymbolicLink()) {
            stack.push(entryPath)
          }
          continue
        }
        if (!d.isFile() && !isUnknownDirent(d)) {
          continue
        }
        const stat = await lstatOrNull(entryPath)
        if (!stat || stat.isSymbolicLink()) {
          continue
        }
        if (stat.isDirectory()) {
          stack.push(entryPath)
        } else if (stat.isFile() && onFile(stat.size) === false) {
          return
        }
      }
    } finally {
      await handle.close().catch(() => {})
    }
  }
}

export async function inspectClaudeProfileRemoval(
  args: ProfileRemovalArgs & { signal?: AbortSignal; timeoutMs?: number }
): Promise<ClaudeAccountRemovalInspection> {
  const { home } = describeClaudeProfile(args.dataRoot, args.accountId, {
    executionHostId: 'local',
    runtime: 'host'
  })
  const deadlineAt = Date.now() + (args.timeoutMs ?? 15_000)
  const checkBudget = () => {
    const message = args.signal?.aborted
      ? 'Measurement was cancelled.'
      : Date.now() > deadlineAt
        ? 'Timed out measuring account conversations.'
        : null
    if (message) {
      throw new Error(message)
    }
  }
  try {
    checkBudget()
    await validatedClaudeProfileHomeAsync(args)
    checkBudget()
    const homeStat = await lstatOrNull(home)
    if (!homeStat) {
      return {
        status: 'measured',
        ownHistoryBytes: 0,
        ownHistoryFileCount: 0,
        profileHomePath: home
      }
    }
    if (homeStat.isSymbolicLink() || !homeStat.isDirectory()) {
      throw new Error('Claude profile folder is not a regular directory.')
    }
    const homeReal = (await realpathOrNull(home)) ?? home
    const owned = (await listProfileEntries(home, checkBudget)).filter(
      ({ name, stat }) =>
        isClaudeOwnedHistoryName(name) &&
        !stat.isSymbolicLink() &&
        !(stat.isFile() && stat.nlink > 1n)
    )
    const reverseTargets = await collectReverseSharedTargets(
      args,
      homeReal,
      owned.map((e) => e.name),
      checkBudget
    )
    const isProtected = (entryPath: string) =>
      reverseTargets.some((t) => pathsContains(t, join(homeReal, relative(home, entryPath))))
    let ownHistoryBytes = 0
    let ownHistoryFileCount = 0
    const addFile = (size: bigint) => {
      ownHistoryBytes += Number(size)
      ownHistoryFileCount += 1
    }
    const dirs: string[] = []
    for (const { path, stat } of owned) {
      if (reverseTargets.length > 0 && isProtected(path)) {
        continue
      }
      if (stat.isFile()) {
        addFile(stat.size)
      } else if (stat.isDirectory()) {
        dirs.push(path)
      }
    }
    await walkRegularFiles(
      dirs,
      addFile,
      checkBudget,
      reverseTargets.length > 0 ? isProtected : undefined
    )
    return { status: 'measured', ownHistoryBytes, ownHistoryFileCount, profileHomePath: home }
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error instanceof Error ? error.message : String(error),
      profileHomePath: home
    }
  }
}
