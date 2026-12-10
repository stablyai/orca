// Paths a project-scoped pairing names inside a shared checkout. A read resolves every symlink and
// must land inside the checkout; a write never passes through a symlink at all. Neither reaches a
// Git directory: its config can hold credentials, and its config and hooks run code on the next
// Git command (this host's own status polling included). A write also never touches Orca's own
// hook files, which this host runs the same way.
import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import type { RpcMethod } from '../core'
import { runConfinedToCheckout } from '../../files/project-checkout-confinement'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../../ipc/filesystem/access/filesystem-auth'

/** A path as the call may run it: the checkout's real path, and the path in it with no symlink. */
export type ConfinedPath = { realRoot: string; relativePath: string }

// Code points HFS+ ignores in names, so `.g‌it` is `.git` there (CVE-2014-9390).
const HFS_IGNORED = /[‌-‏‪-‮⁪-⁯﻿]/g

/** A name as any filesystem might read it: any case, HFS-ignored code points, Windows trailing dots
 *  and spaces, an NTFS stream suffix. */
function foldedName(segment: string): string {
  return segment
    .replace(HFS_IGNORED, '')
    .split(':')[0]
    .replace(/[. ]+$/, '')
    .toLowerCase()
}

/** `.git` however it is spelled (`foldedName`), or its 8.3 short name. */
export function isGitDirectoryName(segment: string): boolean {
  const folded = foldedName(segment)
  return folded === '.git' || /^git~\d+$/.test(folded)
}

/** What this host runs on its own from a checkout: `orca.yaml` (setup and archive scripts) and
 *  `.orca` (setup runners, the issue command), however spelled. Hook approval can cover the repo
 *  rather than a script's text, so a rewritten one would run unprompted as the host's user. */
export function isHostRunName(segment: string): boolean {
  const folded = foldedName(segment)
  return folded === 'orca.yaml' || folded === '.orca' || /^orca~\d+(\.yam)?$/.test(folded)
}

/** The segments of a relative path, or null for anything that could leave the checkout. */
function lexicalSegments(relativePath: string): string[] | null {
  if (
    relativePath.includes('\0') ||
    isAbsolute(relativePath) ||
    /^[A-Za-z]:/.test(relativePath) ||
    /^[\\/]/.test(relativePath)
  ) {
    return null
  }
  // Off Windows a backslash is part of a name: refused, never rewritten into another file's path.
  if (process.platform !== 'win32' && relativePath.includes('\\')) {
    return null
  }
  const segments = relativePath.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
  return segments.includes('..') ? null : segments
}

// Both are realpaths, so their spelling is the disk's: exact containment, with no blocking stat.
function inside(realTarget: string, realRoot: string): boolean {
  return isDescendantOrEqualExact(realTarget, realRoot)
}

function rootRelative(realRoot: string, realTarget: string): string {
  const within = relative(realRoot, realTarget)
  return within === '' ? '' : within.split(sep).join('/')
}

type RealPath = { kind: 'real'; path: string } | { kind: 'absent' }

/** null: the path could not be resolved either way (permissions, I/O), so nothing is admitted. */
async function realPathOf(path: string): Promise<RealPath | null> {
  try {
    return { kind: 'real', path: await realpath(path) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent' } : null
  }
}

/** A name that exists though realpath found nothing: a link to a missing target, which may be
 *  outside. Refused like a link to an existing outside target, so neither shows whether it exists. */
async function existsUnresolved(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

/** A read of `relativePath` under `root`: every symlink on the way resolves inside the checkout and
 *  outside any Git directory. A path that does not exist yet passes when its deepest existing
 *  ancestor does, so existence probes still answer "absent". */
export async function confineProjectReadPath(
  root: string,
  relativePath: string
): Promise<ConfinedPath | null> {
  const segments = lexicalSegments(relativePath)
  const rootPath = segments ? await realPathOf(root) : null
  if (!segments || rootPath?.kind !== 'real' || segments.some(isGitDirectoryName)) {
    return null
  }
  const realRoot = rootPath.path
  const missing: string[] = []
  const probe = [...segments]
  for (;;) {
    const real = await realPathOf(resolve(realRoot, ...probe))
    if (real === null) {
      return null
    }
    if (real.kind === 'real') {
      if (!inside(real.path, realRoot)) {
        return null
      }
      const confined = rootRelative(realRoot, join(real.path, ...missing))
      return confined.split('/').some(isGitDirectoryName)
        ? null
        : { realRoot, relativePath: confined }
    }
    if (probe.length === 0 || (await existsUnresolved(resolve(realRoot, ...probe)))) {
      return null
    }
    missing.unshift(probe.pop()!)
  }
}

/** A listing's exclusions, as its handler takes them (absolute paths under `root`, such as nested
 *  worktrees). An exclusion only hides results, so one outside the checkout is dropped, not refused. */
export function checkoutExclusions(
  root: string,
  params: Record<string, unknown>,
  fields: readonly string[] = []
): Record<string, unknown> | null {
  const kept: Record<string, unknown> = {}
  for (const field of fields) {
    const paths = params[field]
    if (paths === undefined) {
      continue
    }
    if (!Array.isArray(paths)) {
      return null
    }
    kept[field] = paths.filter((path) => {
      if (typeof path !== 'string' || path.includes('\0')) {
        return false
      }
      const within = relativePathInsideRoot(root, path)
      return !!within && !within.split(/[\\/]/).includes('..')
    })
  }
  return kept
}

/** `relativePath` under `root` used as spelled (a write, or a Git pathspec whose file Orca may read):
 *  never the checkout itself, never a Git directory, and no component below the checkout that is a
 *  symlink or junction, so it lands exactly where it names. A path that does not exist yet passes. */
export async function confineProjectLiteralPath(
  root: string,
  relativePath: string
): Promise<ConfinedPath | null> {
  const segments = lexicalSegments(relativePath)
  if (!segments || segments.length === 0 || segments.some(isGitDirectoryName)) {
    return null
  }
  const rootPath = await realPathOf(root)
  if (rootPath?.kind !== 'real') {
    return null
  }
  const realRoot = rootPath.path
  let current = realRoot
  for (const segment of segments) {
    current = join(current, segment)
    let isLink: boolean
    try {
      isLink = (await lstat(current)).isSymbolicLink()
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        break
      }
      return null
    }
    if (isLink) {
      return null
    }
  }
  return { realRoot, relativePath: segments.join('/') }
}

/** A write, rename or delete at `relativePath`: a literal path that names nothing this host runs. */
export async function confineProjectWritePath(
  root: string,
  relativePath: string
): Promise<ConfinedPath | null> {
  const confined = await confineProjectLiteralPath(root, relativePath)
  return confined && !confined.relativePath.split('/').some(isHostRunName) ? confined : null
}

// Past this many entries a subtree is refused rather than walked further.
const PROTECTED_WALK_LIMIT = 50_000

function isProtectedName(segment: string): boolean {
  return isGitDirectoryName(segment) || isHostRunName(segment)
}

/** False when the directory at `path` holds a Git directory or a host-run name anywhere below it,
 *  is too large to tell, or cannot be read. Links are matched by name and never followed. */
async function subtreeFreeOfProtectedNames(path: string): Promise<boolean> {
  try {
    if (!(await lstat(path)).isDirectory()) {
      return true
    }
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
  const pending = [path]
  let seen = 0
  while (pending.length > 0) {
    const dir = pending.pop()!
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return false
    }
    seen += entries.length
    if (seen > PROTECTED_WALK_LIMIT) {
      return false
    }
    for (const entry of entries) {
      if (isProtectedName(entry.name)) {
        return false
      }
      if (entry.isDirectory()) {
        pending.push(join(dir, entry.name))
      }
    }
  }
  return true
}

// A recursive delete or a directory rename moves everything below its path, not only the path.
const MOVES_SUBTREE = new Set(['files.delete', 'files.rename'])

/** A write whose every authorized path must still resolve inside the checkout, outside any Git
 *  directory or host-run name, when it runs. */
export function confinedWrite(
  method: RpcMethod,
  paths: { single: ReadonlyMap<string, ConfinedPath> }
): RpcMethod | null {
  const confined = [...paths.single.values()]
  const realRoot = confined[0]?.realRoot
  if (!realRoot) {
    return null
  }
  return {
    ...method,
    handler: (params, context) =>
      runConfinedToCheckout(
        realRoot,
        async () => {
          if (MOVES_SUBTREE.has(method.name)) {
            for (const path of confined) {
              if (!(await subtreeFreeOfProtectedNames(join(path.realRoot, path.relativePath)))) {
                throw new Error(PATH_ACCESS_DENIED_MESSAGE)
              }
            }
          }
          return method.handler(params, context)
        },
        isProtectedName
      )
  }
}
