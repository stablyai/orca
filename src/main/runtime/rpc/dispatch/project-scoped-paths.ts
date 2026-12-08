// Paths a project-scoped pairing names inside a shared checkout. A read resolves every symlink and
// must land inside the checkout; a write never passes through a symlink at all. Neither reaches a
// Git directory: its config can hold credentials, and its config and hooks run code on the next
// Git command (this host's own status polling included).
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDescendantOrEqual } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

/** A path as the call may run it: the checkout's real path, and the path in it with no symlink. */
export type ConfinedPath = { realRoot: string; relativePath: string }

// Code points HFS+ ignores in names, so `.g‌it` is `.git` there (CVE-2014-9390).
const HFS_IGNORED = /[‌-‏‪-‮⁪-⁯﻿]/g

/** `.git` as any filesystem might spell it: any case, HFS-ignored code points, Windows trailing dots
 *  and spaces, an NTFS stream suffix, or its 8.3 short name. */
export function isGitDirectoryName(segment: string): boolean {
  const folded = segment
    .replace(HFS_IGNORED, '')
    .split(':')[0]
    .replace(/[. ]+$/, '')
    .toLowerCase()
  return folded === '.git' || /^git~\d+$/.test(folded)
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
  const segments = relativePath.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
  return segments.includes('..') ? null : segments
}

function inside(realTarget: string, realRoot: string): boolean {
  return isDescendantOrEqual(realTarget, realRoot)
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
    if (probe.length === 0) {
      return null
    }
    missing.unshift(probe.pop()!)
  }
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
