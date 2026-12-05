import { lstat, opendir, readdir, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ClaudeAccountRemovalInspection } from '../../../shared/agent-accounts/managed-account-types'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { MERGE_PENDING_SUFFIX } from '../../filesystem/merged-directory-link'
import { describeClaudeProfile, resolveClaudeDefaultHome } from './claude-profile-paths'
import { ClaudeProfileSurfaceError } from './claude-profile-report'
import { CLAUDE_PROFILE_HISTORY_DIRS } from './setup/claude-profile-history'

const OWNED_DIRS: ReadonlySet<string> = new Set(CLAUDE_PROFILE_HISTORY_DIRS)
const HISTORY_MERGE_RE = /^history\.jsonl\.orca-profile-(?:merge|conflict)(?:-\d+)?$/

export type ProfileRemovalArgs = {
  dataRoot: string
  accountId: string
  userHome?: string
  userConfigDir?: string
}
export type ProfileEntry = { name: string; path: string; stat: BigIntStats }

export const isClaudeOwnedHistoryName = (name: string): boolean =>
  OWNED_DIRS.has(name) ||
  name.endsWith(MERGE_PENDING_SUFFIX) ||
  name === 'history.jsonl' ||
  HISTORY_MERGE_RE.test(name)

const absentAsNull = <T>(promise: Promise<T>): Promise<T | null> =>
  promise.catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })

export const lstatOrNull = (p: string): Promise<BigIntStats | null> =>
  absentAsNull(lstat(p, { bigint: true }))

const realpathOrNull = (p: string): Promise<string | null> => absentAsNull(realpath(p))

function pathsOverlap(left: string, right: string): boolean {
  const [a, b] =
    process.platform === 'win32' ? [left.toLowerCase(), right.toLowerCase()] : [left, right]
  const contains = (root: string, child: string) => {
    const rel = relative(root, child)
    return !rel || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
  }
  return contains(a, b) || contains(b, a)
}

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
    throw new ClaudeProfileSurfaceError(
      'invalid-profile',
      'Claude profile destination escapes its root'
    )
  }
  let cursor = resolve(args.dataRoot)
  for (const part of suffix.split(sep)) {
    cursor = join(cursor, part)
    if ((await lstatOrNull(cursor))?.isSymbolicLink()) {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile path contains a link')
    }
  }
  const homeReal = await canonicalAsync(home)
  const defaults = [join(userHome, '.claude'), join(userHome, '.config', 'claude')]
  if (args.userConfigDir !== undefined) {
    defaults.push(args.userConfigDir)
  }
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

export async function listProfileEntries(dir: string): Promise<ProfileEntry[]> {
  const entries: ProfileEntry[] = []
  for (const name of await readdir(dir)) {
    const path = join(dir, name)
    const stat = await lstatOrNull(path)
    if (stat) {
      entries.push({ name, path, stat })
    }
  }
  return entries
}

/** Real history entries targeted by System default or another profile must never be measured or deleted. */
export async function collectReverseSharedNames(
  args: ProfileRemovalArgs,
  home: string,
  names: readonly string[]
): Promise<Set<string>> {
  const protectedNames = new Set<string>()
  if (names.length === 0) {
    return protectedNames
  }
  const profilesDir = join(args.dataRoot, 'claude-profiles')
  const ids = await readdir(profilesDir).catch(() => [])
  const siblings = [
    resolveClaudeDefaultHome(args.userHome ?? homedir(), args.userConfigDir),
    ...ids.filter((id) => id !== args.accountId).map((id) => join(profilesDir, id, 'home'))
  ]
  const siblingReals: string[] = []
  for (const sibling of siblings) {
    const real = await realpathOrNull(sibling)
    if (real) {
      siblingReals.push(real)
    }
  }
  for (const name of names) {
    const entryReal = await realpathOrNull(join(home, name))
    if (!entryReal) {
      continue
    }
    if (siblingReals.some((target) => pathsOverlap(entryReal, target))) {
      protectedNames.add(name)
      continue
    }
    for (const sibling of siblings) {
      const target = await realpathOrNull(join(sibling, name))
      if (target && pathsOverlap(entryReal, target)) {
        protectedNames.add(name)
        break
      }
    }
  }
  return protectedNames
}

export async function walkRegularFiles(
  roots: string[],
  onFile: (size: bigint) => boolean | void,
  checkBudget?: () => void
): Promise<void> {
  const stack = [...roots]
  while (stack.length > 0) {
    checkBudget?.()
    const current = stack.pop()!
    const handle = await opendir(current)
    try {
      for await (const dirent of handle) {
        checkBudget?.()
        if (dirent.isSymbolicLink()) {
          continue
        }
        const entryPath = join(current, dirent.name)
        if (dirent.isDirectory()) {
          if (process.platform === 'win32' && (await lstatOrNull(entryPath))?.isSymbolicLink()) {
            continue
          }
          stack.push(entryPath)
        } else if (
          dirent.isFile() ||
          (!dirent.isBlockDevice() &&
            !dirent.isCharacterDevice() &&
            !dirent.isFIFO() &&
            !dirent.isSocket())
        ) {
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
  try {
    await validatedClaudeProfileHomeAsync(args)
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
    const owned = (await listProfileEntries(home)).filter(
      ({ name, stat }) =>
        isClaudeOwnedHistoryName(name) &&
        !stat.isSymbolicLink() &&
        !(stat.isFile() && stat.nlink > 1n)
    )
    const reverseShared = await collectReverseSharedNames(
      args,
      home,
      owned.map((e) => e.name)
    )
    const deadlineAt = Date.now() + (args.timeoutMs ?? 15_000)
    let ownHistoryBytes = 0
    let ownHistoryFileCount = 0
    const dirs: string[] = []
    for (const { name, path, stat } of owned) {
      if (!reverseShared.has(name) && stat.isFile()) {
        ownHistoryBytes += Number(stat.size)
        ownHistoryFileCount += 1
      } else if (!reverseShared.has(name) && stat.isDirectory()) {
        dirs.push(path)
      }
    }
    await walkRegularFiles(
      dirs,
      (size) => {
        ownHistoryBytes += Number(size)
        ownHistoryFileCount += 1
      },
      () => {
        if (args.signal?.aborted) {
          throw new Error('Measurement was cancelled.')
        }
        if (Date.now() > deadlineAt) {
          throw new Error('Timed out measuring account conversations.')
        }
      }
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
