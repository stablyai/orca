import { realpath } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import {
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '../../../../shared/file-access/cross-platform-path'

/**
 * Codex archives a rollout idle 7+ days as a flat `.jsonl.zst` in `archived_sessions`, a sibling of
 * the `sessions` tree rather than a folder inside it. An archived rollout is the same conversation,
 * so it carries the same credential provenance and resumes from the same dated tail.
 */
const ARCHIVED_ROLLOUT_NAME = /^rollout-[^/:]+\.jsonl(?:\.zst)?$/

/** The `YYYY/MM/DD/rollout-*.jsonl` a rollout's file name states it started on. */
const ROLLOUT_START_STAMP = /^rollout-(\d{4})-(\d{2})-(\d{2})T/

// The live rollout tree uses a dated layout. Archives have separately validated flat names.
const CLAIMED_CODEX_ROLLOUT_TAIL = String.raw`\d{4}/\d{2}/\d{2}/rollout-[^/]+\.jsonl(?:\.zst)?`
const TRUSTED_CODEX_ROLLOUT_TAIL = String.raw`\d{4}/\d{2}/\d{2}/rollout-[^/:]+\.jsonl(?:\.zst)?`
const ROLLOUT_RELATIVE_PATH = new RegExp(`^${TRUSTED_CODEX_ROLLOUT_TAIL}$`)
// Match the case folding used for trusted Windows homes.
const CODEX_ROLLOUT_LAYOUT_PATH = new RegExp(`(?:^|/)sessions/${CLAIMED_CODEX_ROLLOUT_TAIL}$`, 'i')

// Only fold extended drive paths; reject device namespaces and extended UNC paths.
export function toCodexTrustedPathComparisonCopy(filePath: string): string | null {
  if (filePath.startsWith('\\\\.\\')) {
    return null
  }
  return filePath.startsWith('\\\\?\\')
    ? (filePath.match(/^\\\\\?\\([A-Za-z]:[\\/][\s\S]*)$/)?.[1] ?? null)
    : filePath
}

function rolloutRelativePath(root: string, filePath: string, layout: RegExp): string | null {
  const comparisonRoot = toCodexTrustedPathComparisonCopy(root)
  const comparisonPath = toCodexTrustedPathComparisonCopy(filePath)
  if (!comparisonRoot || !comparisonPath) {
    return null
  }
  // Windows-syntax suffixes use slashes; POSIX keeps a backslash as a name byte.
  const tail = relativePathInsideRoot(comparisonRoot, comparisonPath)
  return tail && layout.test(tail) ? tail : null
}

export function codexDatedRolloutRelativePath(
  sessionsRoot: string,
  filePath: string
): string | null {
  return rolloutRelativePath(sessionsRoot, filePath, ROLLOUT_RELATIVE_PATH)
}

function archivedRolloutRelativePath(archiveRoot: string, filePath: string): string | null {
  return rolloutRelativePath(archiveRoot, filePath, ARCHIVED_ROLLOUT_NAME)
}

// Each layout is checked relative to its own trusted directory, including after realpath.
export const ROLLOUT_ROOTS = [
  {
    directory: 'sessions',
    relativePath: codexDatedRolloutRelativePath,
    physicalTail: ROLLOUT_RELATIVE_PATH
  },
  {
    directory: 'archived_sessions',
    relativePath: archivedRolloutRelativePath,
    physicalTail: ARCHIVED_ROLLOUT_NAME
  }
] as const

/** The tail a resume targets for a rollout in either the dated tree or its flat archive. */
export function codexRolloutResumeTail(sessionsRoot: string, filePath: string): string | null {
  return (
    codexDatedRolloutRelativePath(sessionsRoot, filePath) ??
    archivedCodexRolloutResumeTail(sessionsRoot, filePath)
  )
}

/**
 * The `YYYY/MM/DD/` tail a resume of an archived rollout targets. It keeps `.zst`: a resume
 * hard-links the file, so a compressed source must never be named as plain JSON, and Codex already
 * stores `.jsonl.zst` in the dated tree.
 */
function archivedCodexRolloutResumeTail(sessionsRoot: string, filePath: string): string | null {
  const root = toCodexTrustedPathComparisonCopy(sessionsRoot)
  const name =
    root && archivedRolloutRelativePath(join(dirname(root), 'archived_sessions'), filePath)
  const stamp = name ? ROLLOUT_START_STAMP.exec(name) : null
  return stamp ? `${stamp[1]}/${stamp[2]}/${stamp[3]}/${name}` : null
}

/** Recognize rejected Codex provenance even under a removed or untrusted home. */
export function claimsCodexRolloutLayout(transcriptPath: string | undefined): boolean {
  const persistedPath = transcriptPath?.trim()
  if (!persistedPath) {
    return false
  }
  const slashPath = isWindowsAbsolutePathLike(persistedPath)
    ? persistedPath.replace(/\\/g, '/')
    : persistedPath
  return (
    CODEX_ROLLOUT_LAYOUT_PATH.test(slashPath) ||
    /(?:^|\/)archived_sessions\/rollout-[^/]+\.jsonl(?:\.zst)?$/i.test(slashPath)
  )
}

// Compare real paths using the native filesystem rules to retain exact directory boundaries.
export async function resolvePhysicalRollout(
  path: string,
  root: string,
  physicalTail: RegExp
): Promise<boolean> {
  const rollout = await realpath(path).catch(() => null)
  return rollout !== null && physicalTail.test(relative(root, rollout).split(sep).join('/'))
}
