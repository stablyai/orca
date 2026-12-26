import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type {
  GitDiffBinaryResult,
  GitDiffTextResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitBranchChangeStatus } from '../../../../shared/git/status/git-status-types'
import type { GitLabMRFile } from '../../../../shared/gitlab/gitlab-types'
import {
  getLargeDiffRenderLimit,
  MAX_RENDERED_DIFF_COMBINED_CHARACTERS,
  MAX_RENDERED_DIFF_LINES_PER_SIDE,
  type LargeDiffRenderLimit
} from '../../../../shared/source-control/diff/large-diff-render-limit'

// Why: GitLab sends hunks only. Omitted lines keep their real line numbers so Monaco, inline
// comments and hunk folding match the MR, without fetching both file versions.
const OMITTED_LINE = '⋯'
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const NO_NEWLINE_MARKER = '\\ No newline at end of file'

type HunkRow = { kind: 'context' | 'add' | 'del'; text: string }

type ParsedHunk = {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  rows: HunkRow[]
}

export type GitLabMRParsedDiff =
  | {
      kind: 'text'
      originalContent: string
      modifiedContent: string
      commentableNewLines: readonly number[]
      originalLineCount: number
      modifiedLineCount: number
    }
  | {
      kind: 'too-large'
      reason: 'line-count' | 'character-count'
      lineCounts: { original: number; modified: number }
      characterCount: number
    }

export type GitLabMRDiffEntry =
  | {
      kind: 'section'
      file: GitLabMRFile
      section: DiffSection
      commentableNewLines: readonly number[]
    }
  | { kind: 'raw'; file: GitLabMRFile; diff: string }
  | { kind: 'unavailable'; file: GitLabMRFile }

function parseHunks(diff: string): ParsedHunk[] {
  const lines = diff.split('\n')
  if (lines.at(-1) === '') {
    lines.pop()
  }
  const hunks: ParsedHunk[] = []
  let current: ParsedHunk | null = null
  for (const raw of lines) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.startsWith('@@')) {
      const header = HUNK_HEADER_RE.exec(line)
      if (!header) {
        current = null
        continue
      }
      current = {
        oldStart: Number(header[1]),
        oldCount: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newCount: header[4] === undefined ? 1 : Number(header[4]),
        rows: []
      }
      hunks.push(current)
      continue
    }
    if (!current || line === NO_NEWLINE_MARKER || line.startsWith('\\')) {
      continue
    }
    if (line.startsWith('+')) {
      current.rows.push({ kind: 'add', text: line.slice(1) })
    } else if (line.startsWith('-')) {
      current.rows.push({ kind: 'del', text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      current.rows.push({ kind: 'context', text: line.slice(1) })
    } else if (line === '') {
      current.rows.push({ kind: 'context', text: '' })
    }
  }
  return hunks
}

function hunkStartIndexes(hunk: ParsedHunk): { oldIndex: number; newIndex: number } {
  return {
    // A zero-count range names the line before the change, as `diff -u` writes it.
    oldIndex: hunk.oldCount === 0 ? Math.max(0, hunk.oldStart) : Math.max(0, hunk.oldStart - 1),
    newIndex: hunk.newCount === 0 ? Math.max(0, hunk.newStart) : Math.max(0, hunk.newStart - 1)
  }
}

export function parseGitLabUnifiedDiff(diff: string): GitLabMRParsedDiff | null {
  const hunks = parseHunks(diff)
  if (hunks.length === 0) {
    return null
  }

  let originalLineCount = 0
  let modifiedLineCount = 0
  const commentable = new Set<number>()
  for (const hunk of hunks) {
    let { oldIndex, newIndex } = hunkStartIndexes(hunk)
    for (const row of hunk.rows) {
      if (row.kind !== 'add') {
        oldIndex += 1
      }
      if (row.kind !== 'del') {
        commentable.add(newIndex + 1)
        newIndex += 1
      }
    }
    originalLineCount = Math.max(originalLineCount, oldIndex)
    modifiedLineCount = Math.max(modifiedLineCount, newIndex)
  }

  if (
    originalLineCount > MAX_RENDERED_DIFF_LINES_PER_SIDE ||
    modifiedLineCount > MAX_RENDERED_DIFF_LINES_PER_SIDE
  ) {
    return {
      kind: 'too-large',
      reason: 'line-count',
      lineCounts: { original: originalLineCount, modified: modifiedLineCount },
      characterCount: diff.length
    }
  }
  // Placeholder newlines are the other reconstructed characters that scale with the file.
  const characterCount = diff.length + originalLineCount + modifiedLineCount
  if (characterCount > MAX_RENDERED_DIFF_COMBINED_CHARACTERS) {
    return {
      kind: 'too-large',
      reason: 'character-count',
      lineCounts: { original: originalLineCount, modified: modifiedLineCount },
      characterCount
    }
  }

  const originalLines = Array<string>(originalLineCount).fill(OMITTED_LINE)
  const modifiedLines = Array<string>(modifiedLineCount).fill(OMITTED_LINE)
  for (const hunk of hunks) {
    let { oldIndex, newIndex } = hunkStartIndexes(hunk)
    for (const row of hunk.rows) {
      if (row.kind === 'context') {
        originalLines[oldIndex] = row.text
        modifiedLines[newIndex] = row.text
        oldIndex += 1
        newIndex += 1
      } else if (row.kind === 'add') {
        modifiedLines[newIndex] = row.text
        newIndex += 1
      } else {
        originalLines[oldIndex] = row.text
        oldIndex += 1
      }
    }
  }

  return {
    kind: 'text',
    originalContent: originalLines.join('\n'),
    modifiedContent: modifiedLines.join('\n'),
    commentableNewLines: [...commentable].sort((a, b) => a - b),
    originalLineCount,
    modifiedLineCount
  }
}

function mapGitLabFileStatus(status: GitLabMRFile['status']): GitBranchChangeStatus {
  switch (status) {
    case 'added':
      return 'added'
    case 'removed':
      return 'deleted'
    case 'renamed':
      return 'renamed'
    case 'copied':
      return 'copied'
    case 'modified':
    case 'changed':
    case 'unchanged':
      return 'modified'
  }
}

function baseSection(file: GitLabMRFile, keyPrefix: string) {
  return {
    key: `${keyPrefix}:${file.path}`,
    path: file.path,
    status: mapGitLabFileStatus(file.status),
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    added: file.additions,
    removed: file.deletions,
    collapsed: false,
    loading: false,
    dirty: false
  }
}

function tooLargeRenderLimit(
  parsed: Extract<GitLabMRParsedDiff, { kind: 'too-large' }>
): LargeDiffRenderLimit {
  return {
    limited: true,
    reason: parsed.reason,
    lineCounts: parsed.lineCounts,
    lineCountsAreMinimum: { original: true, modified: true },
    characterCount: parsed.characterCount,
    limits: {
      maxLinesPerSide: MAX_RENDERED_DIFF_LINES_PER_SIDE,
      maxCombinedCharacters: MAX_RENDERED_DIFF_COMBINED_CHARACTERS
    }
  }
}

function textDiffResult(originalContent: string, modifiedContent: string): GitDiffTextResult {
  return {
    kind: 'text',
    originalContent,
    modifiedContent,
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

function binaryDiffResult(): GitDiffBinaryResult {
  return {
    kind: 'binary',
    originalContent: '',
    modifiedContent: '',
    originalIsBinary: true,
    modifiedIsBinary: true
  }
}

export function buildGitLabMRDiffEntries(
  files: readonly GitLabMRFile[],
  keyPrefix = 'gitlab-mr'
): GitLabMRDiffEntry[] {
  return files.map((file): GitLabMRDiffEntry => {
    const shared = baseSection(file, keyPrefix)
    if (file.isBinary) {
      return {
        kind: 'section',
        file,
        commentableNewLines: [],
        section: {
          ...shared,
          originalContent: '',
          modifiedContent: '',
          diffResult: binaryDiffResult(),
          largeDiffRenderLimit: null
        }
      }
    }
    const diff = file.diff
    if (!diff) {
      return { kind: 'unavailable', file }
    }
    const parsed = parseGitLabUnifiedDiff(diff)
    if (!parsed) {
      return { kind: 'raw', file, diff }
    }
    if (parsed.kind === 'too-large') {
      return {
        kind: 'section',
        file,
        commentableNewLines: [],
        section: {
          ...shared,
          originalContent: '',
          modifiedContent: '',
          diffResult: textDiffResult('', ''),
          largeDiffRenderLimit: tooLargeRenderLimit(parsed)
        }
      }
    }
    return {
      kind: 'section',
      file,
      commentableNewLines: parsed.commentableNewLines,
      section: {
        ...shared,
        originalContent: parsed.originalContent,
        modifiedContent: parsed.modifiedContent,
        diffResult: textDiffResult(parsed.originalContent, parsed.modifiedContent),
        largeDiffRenderLimit: getLargeDiffRenderLimit({
          originalContent: parsed.originalContent,
          modifiedContent: parsed.modifiedContent
        })
      }
    }
  })
}
