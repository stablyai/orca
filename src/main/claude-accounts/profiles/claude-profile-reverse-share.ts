import { lstat, readdir, realpath } from 'node:fs/promises'
import type { BigIntStats, Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../shared/open-directory'
import { resolveClaudeDefaultHome } from './claude-profile-paths'

export type ProfileRemovalArgs = {
  dataRoot: string
  accountId: string
  userHome?: string
  userConfigDir?: string
}

const absentAsNull = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })

export const lstatOrNull = (p: string): Promise<BigIntStats | null> =>
  absentAsNull(lstat(p, { bigint: true }))
export const realpathOrNull = (p: string): Promise<string | null> => absentAsNull(realpath(p))

export function pathsContains(root: string, child: string): boolean {
  const [a, b] =
    process.platform === 'win32' ? [root.toLowerCase(), child.toLowerCase()] : [root, child]
  const rel = relative(a, b)
  return !rel || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

export const pathsOverlap = (a: string, b: string): boolean =>
  pathsContains(a, b) || pathsContains(b, a)

export const isUnknownDirent = (d: Dirent): boolean =>
  !d.isBlockDevice() && !d.isCharacterDevice() && !d.isFIFO() && !d.isSocket()

async function collectNestedLinks(
  root: string,
  onLink: (linkPath: string) => Promise<void>,
  checkBudget?: () => void
): Promise<void> {
  const stack = [root]
  while (stack.length > 0) {
    checkBudget?.()
    const current = stack.pop()!
    const handle = await openDirectory(current).catch(() => null)
    if (!handle) {
      continue
    }
    try {
      for await (const d of handle) {
        checkBudget?.()
        if (d.isFile()) {
          continue
        }
        const child = join(current, d.name)
        const info =
          d.isSymbolicLink() || (d.isDirectory() && process.platform !== 'win32')
            ? null
            : d.isDirectory() || isUnknownDirent(d)
              ? await lstatOrNull(child)
              : null
        if (d.isSymbolicLink() || info?.isSymbolicLink()) {
          await onLink(child)
        } else if (d.isDirectory() || info?.isDirectory()) {
          stack.push(child)
        }
      }
    } finally {
      await handle.close().catch(() => {})
    }
  }
}

/** Real history entries (including nested targets) pointed to by System default or another profile. */
export async function collectReverseSharedTargets(
  args: ProfileRemovalArgs,
  homeReal: string,
  names: readonly string[],
  checkBudget?: () => void
): Promise<string[]> {
  if (names.length === 0) {
    return []
  }
  checkBudget?.()
  const profilesDir = join(args.dataRoot, 'claude-profiles')
  const ids = await readdir(profilesDir).catch(() => [])
  const siblings = [
    resolveClaudeDefaultHome(args.userHome ?? homedir(), args.userConfigDir),
    ...ids.filter((id) => id !== args.accountId).map((id) => join(profilesDir, id, 'home'))
  ]
  const targets: string[] = []
  const existingSiblings: string[] = []
  for (const sibling of siblings) {
    checkBudget?.()
    const real = await realpathOrNull(sibling)
    if (!real) {
      continue
    }
    if (pathsContains(real, homeReal)) {
      return [real]
    }
    if (pathsContains(homeReal, real)) {
      targets.push(real)
    }
    existingSiblings.push(sibling)
  }
  const recordIfOverlaps = async (linkPath: string): Promise<void> => {
    const target = await realpathOrNull(linkPath)
    if (target && pathsOverlap(homeReal, target)) {
      targets.push(target)
    }
  }
  for (const sibling of existingSiblings) {
    for (const name of names) {
      checkBudget?.()
      const candidate = join(sibling, name)
      const stat = await lstatOrNull(candidate)
      if (stat?.isSymbolicLink()) {
        await recordIfOverlaps(candidate)
      } else if (stat?.isDirectory()) {
        await collectNestedLinks(candidate, recordIfOverlaps, checkBudget)
      }
    }
  }
  return targets
}
