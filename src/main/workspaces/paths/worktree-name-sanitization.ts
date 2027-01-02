import { escapeWindowsDeviceName } from '#shared/browser/downloads/browser-download-filename'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import {
  containsEmoji,
  replaceKnownEmojiWithShortcodes,
  setEmojiShortcodeDatasetLoader
} from '#shared/text/emoji-shortcode-catalog'
import { clampUtf8TextPrefix } from '#shared/text/utf8-byte-limits'
import { requireEmojiShortcodeDataset } from './deferred-emoji-shortcode-dataset'
import {
  DEFAULT_WORKTREE_FOLDER_NAME_PATTERN,
  fillWorktreeFolderNamePattern,
  parseWorktreeFolderNamePattern
} from '#shared/worktree/paths/worktree-folder-name-pattern'

setEmojiShortcodeDatasetLoader(requireEmojiShortcodeDataset)

// Why: NFC reorders a mark run in quadratic time; real text stays within Unicode's 30-mark stream-safe limit.
const MAX_COMPOSED_MARK_RUN_LENGTH = 64

function sanitizeNameSegment(input: string): string {
  // Why: vowel signs, viramas and accents are combining marks that belong to their letter; NFC makes a
  // decomposed run match the bytes macOS Git (precomposeunicode) and Linux Git both store.
  return input
    .replace(/(\P{M})\p{M}+/gu, (run, base) =>
      run.length > MAX_COMPOSED_MARK_RUN_LENGTH ? `${base}-` : run.normalize('NFC')
    )
    .trim()
    .replace(/[^\p{L}\p{M}\p{N}._-]+|(?=\p{M})\p{Default_Ignorable_Code_Point}/gu, '-')
    .replace(/(^|[._-])\p{M}+/gu, '$1')
    .replace(/-+/g, '-')
}

/** Makes one already-sanitized folder or ref segment acceptable to Git and, on Windows, to the filesystem. */
export function finishWorktreeNameSegment(segment: string, gitPlatform: NodeJS.Platform): string {
  // Why: Git rejects `..` and edge dots in a ref, Windows drops a folder's trailing dot, and Git for
  // Windows cannot create a folder or ref file named like a device. The lookbehind keeps the trailing
  // strip linear on long inner dot/hyphen runs.
  return escapeWindowsDeviceName(
    segment.replace(/\.{2,}/g, '.').replace(/^[.-]+|(?<![.-])[.-]+$/g, ''),
    gitPlatform
  )
}

export function finishWorktreeBranchSegment(segment: string, gitPlatform: NodeJS.Platform): string {
  // Why: Git rejects a ref component ending in .lock.
  return finishWorktreeNameSegment(segment, gitPlatform).replace(/-?\.lock$/, '-lock')
}

// Why: ext4 caps a folder or ref file name at 255 UTF-8 bytes; this leaves room for a `-N` suffix and Git's `.lock`.
const MAX_TASK_NAME_SEGMENT_BYTES = 240

export function clampTaskNameSegment(segment: string): string {
  const prefix = clampUtf8TextPrefix(segment, MAX_TASK_NAME_SEGMENT_BYTES)
  // Why: a cut before a combining mark would keep its base letter without the mark.
  return /^\p{M}/u.test(segment.slice(prefix.length)) ? prefix.replace(/\P{M}\p{M}*$/u, '') : prefix
}

/** WSL-backed repos keep device names: only Git for Windows rejects them, distro Git does not. */
export function getWorktreeNameGitPlatform(
  repoPath: string,
  localWorktreeGitOptions: { wslDistro?: string }
): NodeJS.Platform {
  return wslDistroForCommand(repoPath, localWorktreeGitOptions.wslDistro)
    ? 'linux'
    : process.platform
}

/** Sanitizes each `/` segment of a branch name; returns '' when nothing Git-safe remains. */
export function sanitizeWorktreeBranchSegments(
  input: string,
  gitPlatform: NodeJS.Platform
): string {
  return replaceKnownEmojiWithShortcodes(input)
    .split('/')
    .map((segment) => finishWorktreeBranchSegment(sanitizeNameSegment(segment), gitPlatform))
    .filter(Boolean)
    .join('/')
}

export function sanitizeWorktreeBranchName(
  input: string,
  gitPlatform: NodeJS.Platform = process.platform
): string {
  return (
    sanitizeWorktreeBranchSegments(input, gitPlatform) || sanitizeWorktreeName(input, gitPlatform)
  )
}

export function sanitizeWorktreeName(
  input: string,
  gitPlatform: NodeJS.Platform = process.platform
): string {
  // Preserve Unicode letters/numbers: Git permits them and workspace names must support users' languages.
  const sanitized = finishWorktreeNameSegment(
    sanitizeNameSegment(replaceKnownEmojiWithShortcodes(input)),
    gitPlatform
  )

  if (!sanitized && containsEmoji(input)) {
    return 'workspace'
  }

  if (!sanitized || sanitized === '.' || sanitized === '..') {
    throw new Error('Invalid worktree name')
  }

  return sanitized
}

// Most filesystems cap one path component at 255 bytes.
const MAX_FOLDER_NAME_BYTES = 255

function sanitizeRepoName(repoName: string, gitPlatform: NodeJS.Platform): string {
  try {
    return sanitizeWorktreeName(repoName, gitPlatform)
  } catch {
    return ''
  }
}

/** Fills the folder-name pattern; an invalid pattern or result falls back to `{name}{salt}`. */
export function formatWorktreeFolderName(args: {
  pattern: string | undefined
  repoName: string
  name: string
  salt: string
  gitPlatform: NodeJS.Platform
}): string {
  const fallback = `${args.name}${args.salt}`
  const parsed = parseWorktreeFolderNamePattern(
    args.pattern ?? DEFAULT_WORKTREE_FOLDER_NAME_PATTERN
  )
  if (!parsed.ok) {
    return fallback
  }
  const values = {
    repo: sanitizeRepoName(args.repoName, args.gitPlatform),
    name: args.name,
    salt: args.salt
  }
  const filled = fillWorktreeFolderNamePattern(parsed.parts, values)
  // The caller sanitized the name for its own Git platform; only text the pattern adds needs this one.
  if (filled === fallback) {
    return fallback
  }
  const folder = finishWorktreeNameSegment(filled, args.gitPlatform)
  const fits = new TextEncoder().encode(folder).length <= MAX_FOLDER_NAME_BYTES
  return folder && folder !== '.' && fits ? folder : fallback
}
