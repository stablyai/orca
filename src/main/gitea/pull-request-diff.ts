import type {
  GiteaDiffHunk,
  GiteaDiffLine,
  GiteaPrDiff,
  GiteaPrDiffFile,
  GiteaPrFileStatus
} from '#shared/source-control/gitea/gitea-pr-types'
import { requestTextAtBase } from './api-request'
import { nonEmptyGiteaPath, trimmedGiteaText } from './pull-request-summary'
import {
  assertGiteaPrHeadMatches,
  readGiteaPrHeadSha,
  resolveGiteaPrRepo,
  type GiteaLocalGitOptions
} from './pull-request-read'

const DIFF_TIMEOUT_MS = 30_000
const MAX_DIFF_BYTES = 12 * 1024 * 1024
/** Past this a file's diff arrives folded; the phone asks for it with `expand`. */
export const COLLAPSED_DIFF_LINES = 1_500
/** The most diff lines one answer carries, expanded or not. */
export const MAX_DIFF_LINES = 8_000

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const QUOTED_HEADER_RE = /^diff --git "(.*)" "(.*)"$/
const PLAIN_HEADER_RE = /^diff --git a\/(.*) b\/(.*)$/

/** A parsed file before the wire contract folds or caps it. */
export type ParsedGiteaDiffFile = Omit<GiteaPrDiffFile, 'collapsed' | 'truncated' | 'totalLines'>

/** Git quotes a path with C escapes when it holds bytes it cannot show; decode them back to text. */
function unquoteGitPath(value: string): string {
  let quoted = value
  if (quoted.startsWith('"') && quoted.endsWith('"')) {
    quoted = quoted.slice(1, -1)
  }
  if (!/\\/.test(quoted)) {
    return quoted
  }
  const bytes: number[] = []
  for (let i = 0; i < quoted.length; i++) {
    const char = quoted[i]
    if (char !== '\\') {
      bytes.push(...new TextEncoder().encode(char))
      continue
    }
    const octal = /^[0-7]{1,3}/.exec(quoted.slice(i + 1, i + 4))?.[0]
    if (octal) {
      bytes.push(Number.parseInt(octal, 8))
      i += octal.length
      continue
    }
    const escaped = quoted[i + 1]
    const simple: Record<string, number> = {
      n: 10,
      t: 9,
      '\\': 92,
      '"': 34,
      a: 7,
      b: 8,
      f: 12,
      r: 13,
      v: 11
    }
    if (escaped !== undefined && escaped in simple) {
      bytes.push(simple[escaped]!)
      i += 1
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

function stripAbPrefix(raw: string): string | null {
  // A `--- a/file\ttime` line names a timestamp after a tab; keep spaces inside the path itself.
  const value = raw.split('\t')[0]!
  if (value === '/dev/null') {
    return null
  }
  if (value.startsWith('"')) {
    const inner = unquoteGitPath(value)
    return inner.startsWith('a/') || inner.startsWith('b/') ? inner.slice(2) : inner
  }
  return value.startsWith('a/') || value.startsWith('b/') ? value.slice(2) : value
}

function unquoteAbPath(value: string): string | null {
  const inner = unquoteGitPath(value)
  const bare = inner.startsWith('a/') || inner.startsWith('b/') ? inner.slice(2) : inner
  return bare === '/dev/null' ? null : bare
}

function parseDiffGitHeader(line: string): { oldPath: string | null; newPath: string | null } {
  // A quoted pair is one header for a path with a space, tab or unshowable byte; each side is then quoted alone.
  const quoted = QUOTED_HEADER_RE.exec(line)
  if (quoted) {
    return { oldPath: unquoteAbPath(quoted[1]!), newPath: unquoteAbPath(quoted[2]!) }
  }
  if (line.startsWith('diff --git a/')) {
    const rest = line.slice('diff --git a/'.length)
    // Prefer a symmetric split so paths containing " b/" (e.g. binary diffs without ---/+++) stay intact.
    for (let idx = rest.indexOf(' b/'); idx !== -1; idx = rest.indexOf(' b/', idx + 1)) {
      const left = rest.slice(0, idx)
      const right = rest.slice(idx + 3)
      if (left === right) {
        return { oldPath: left, newPath: right }
      }
    }
  }
  const plain = PLAIN_HEADER_RE.exec(line)
  if (plain) {
    return { oldPath: plain[1], newPath: plain[2] }
  }
  return { oldPath: null, newPath: null }
}

type FileMeta = {
  minusPath: string | null
  plusPath: string | null
  renameFrom: string | null
  renameTo: string | null
  newFile: boolean
  deletedFile: boolean
}

function finalize(file: ParsedGiteaDiffFile, meta: FileMeta): ParsedGiteaDiffFile {
  const path = meta.renameTo ?? meta.plusPath ?? meta.renameFrom ?? meta.minusPath ?? file.path
  let status: GiteaPrFileStatus
  if (meta.newFile || (meta.minusPath === null && meta.plusPath !== null)) {
    status = 'added'
  } else if (meta.deletedFile || (meta.plusPath === null && meta.minusPath !== null)) {
    status = 'removed'
  } else if (meta.renameTo !== null) {
    status = 'renamed'
  } else {
    status = file.hunks.length === 0 && !file.isBinary ? 'changed' : 'modified'
  }
  const candidate = meta.renameFrom ?? meta.minusPath
  const oldPath = candidate !== null && candidate !== path ? candidate : null
  return { ...file, path, oldPath, status }
}

/** Reads an `@@` header into a hunk on `file`; a malformed header leaves the reader on the last hunk. */
function startGiteaHunk(line: string, file: ParsedGiteaDiffFile): GiteaDiffHunk | null {
  const match = HUNK_RE.exec(line)
  if (!match) {
    return null
  }
  const hunk = {
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4]),
    lines: []
  }
  file.hunks.push(hunk)
  return hunk
}

/**
 * Splits a pull request's unified diff into files with numbered hunks. Pure, so the reader and its tests share it.
 */
export function parseGiteaUnifiedDiff(diff: string): ParsedGiteaDiffFile[] {
  const files: ParsedGiteaDiffFile[] = []
  let file: ParsedGiteaDiffFile | null = null
  let meta: FileMeta | null = null
  let hunk: GiteaDiffHunk | null = null
  let oldNumber = 0
  let newNumber = 0
  let lastLine: GiteaDiffLine | null = null
  const lines = diff.split('\n')
  const lastEmpty = diff.endsWith('\n') ? lines.length - 1 : -1

  for (let index = 0; index < lines.length; index++) {
    if (index === lastEmpty) {
      break
    }
    let line = lines[index]!
    if (line.endsWith('\r')) {
      line = line.slice(0, -1)
    }

    if (line.startsWith('diff --git ')) {
      if (file && meta) {
        files.push(finalize(file, meta))
      }
      const header = parseDiffGitHeader(line)
      file = {
        path: header.newPath ?? header.oldPath ?? '',
        oldPath: null,
        status: 'modified',
        isBinary: false,
        additions: 0,
        deletions: 0,
        hunks: []
      }
      meta = {
        minusPath: header.oldPath,
        plusPath: header.newPath,
        renameFrom: null,
        renameTo: null,
        newFile: false,
        deletedFile: false
      }
      hunk = null
      lastLine = null
      continue
    }
    if (!file || !meta) {
      continue
    }

    if (hunk === null) {
      if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
        file.isBinary = true
      } else if (line.startsWith('--- ')) {
        meta.minusPath = stripAbPrefix(line.slice(4))
      } else if (line.startsWith('+++ ')) {
        meta.plusPath = stripAbPrefix(line.slice(4))
      } else if (line.startsWith('rename from ')) {
        meta.renameFrom = unquoteGitPath(line.slice('rename from '.length))
      } else if (line.startsWith('rename to ')) {
        meta.renameTo = unquoteGitPath(line.slice('rename to '.length))
      } else if (line.startsWith('new file mode')) {
        meta.newFile = true
      } else if (line.startsWith('deleted file mode')) {
        meta.deletedFile = true
      } else if (line.startsWith('@@')) {
        const started = startGiteaHunk(line, file)
        if (started) {
          hunk = started
          oldNumber = started.oldStart
          newNumber = started.newStart
        }
      }
      continue
    }

    if (line.startsWith('@@')) {
      const started = startGiteaHunk(line, file)
      if (started) {
        hunk = started
        oldNumber = started.oldStart
        newNumber = started.newStart
        lastLine = null
      }
      continue
    }

    const mark = line.charAt(0)
    let next: GiteaDiffLine
    if (mark === '\\') {
      // "\ No newline at end of file" belongs to the line before it.
      if (lastLine) {
        lastLine.noFinalNewline = true
      }
      continue
    } else if (mark === '+') {
      next = {
        kind: 'add',
        text: line.slice(1),
        oldLineNumber: null,
        newLineNumber: newNumber || null
      }
      newNumber += 1
      file.additions += 1
    } else if (mark === '-') {
      next = {
        kind: 'delete',
        text: line.slice(1),
        oldLineNumber: oldNumber || null,
        newLineNumber: null
      }
      oldNumber += 1
      file.deletions += 1
    } else if (mark === ' ') {
      next = {
        kind: 'context',
        text: line.slice(1),
        oldLineNumber: oldNumber || null,
        newLineNumber: newNumber || null
      }
      oldNumber += 1
      newNumber += 1
    } else {
      // A context line that lost its leading space (an empty line); it still counts on both sides.
      next = {
        kind: 'context',
        text: line,
        oldLineNumber: oldNumber || null,
        newLineNumber: newNumber || null
      }
      oldNumber += 1
      newNumber += 1
    }
    hunk.lines.push(next)
    lastLine = next
  }
  if (file && meta) {
    files.push(finalize(file, meta))
  }
  return files
}

export function countGiteaDiffLines(file: Pick<ParsedGiteaDiffFile, 'hunks'>): number {
  return file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0)
}

/** Keeps the first `maxLines` diff lines, so the whole of every hunk before the cut is shown. */
function cutHunks(hunks: readonly GiteaDiffHunk[], maxLines: number): GiteaDiffHunk[] {
  const kept: GiteaDiffHunk[] = []
  let used = 0
  for (const hunk of hunks) {
    if (used >= maxLines) {
      break
    }
    if (used + hunk.lines.length <= maxLines) {
      kept.push(hunk)
      used += hunk.lines.length
      continue
    }
    kept.push({ ...hunk, lines: hunk.lines.slice(0, maxLines - used) })
    used = maxLines
  }
  return kept
}

/** Applies the wire contract: a large diff arrives folded unless asked to expand, and never past the cap. */
export function presentGiteaDiffFile(file: ParsedGiteaDiffFile, expand: boolean): GiteaPrDiffFile {
  const { hunks, ...rest } = file
  const totalLines = countGiteaDiffLines(file)
  const base = { ...rest, totalLines }
  if (totalLines > COLLAPSED_DIFF_LINES && !expand) {
    return { ...base, hunks: [], collapsed: true, truncated: false }
  }
  if (totalLines > MAX_DIFF_LINES) {
    return { ...base, hunks: cutHunks(hunks, MAX_DIFF_LINES), collapsed: false, truncated: true }
  }
  return { ...base, hunks, collapsed: false, truncated: false }
}

export type GiteaPullRequestDiffArgs = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: GiteaLocalGitOptions
  number: number
  filePath?: string | null
  expand?: boolean
  headSha?: string | null
}

export async function getGiteaPullRequestDiff(
  args: GiteaPullRequestDiffArgs
): Promise<GiteaPrDiff | null> {
  const resolved = await resolveGiteaPrRepo(args.repoPath, args.connectionId, args.localGitOptions)
  if (!resolved) {
    return null
  }
  const pullsPath = `/repos/${resolved.repoPath}/pulls/${encodeURIComponent(String(args.number))}`
  const requestedHeadSha = trimmedGiteaText(args.headSha)
  const before = await readGiteaPrHeadSha(resolved, pullsPath, DIFF_TIMEOUT_MS)
  if (!before.found) {
    return null
  }
  if (requestedHeadSha) {
    assertGiteaPrHeadMatches(requestedHeadSha, before.headSha)
  }
  const text = await requestTextAtBase(
    resolved.apiBase,
    `${pullsPath}.diff`,
    { timeoutMs: DIFF_TIMEOUT_MS },
    MAX_DIFF_BYTES,
    true
  )
  if (text === null) {
    return null
  }
  const after = await readGiteaPrHeadSha(resolved, pullsPath, DIFF_TIMEOUT_MS)
  if (!after.found) {
    return null
  }
  assertGiteaPrHeadMatches(before.headSha, after.headSha)
  const parsed = parseGiteaUnifiedDiff(text)
  const paths = parsed.map((file) => file.path)
  const filePath = nonEmptyGiteaPath(args.filePath)
  if (!filePath) {
    return { headSha: before.headSha, file: null, paths }
  }
  // A renamed file is asked for by either name it has on the phone.
  const file = parsed.find(
    (candidate) => candidate.path === filePath || candidate.oldPath === filePath
  )
  return {
    headSha: before.headSha,
    file: file ? presentGiteaDiffFile(file, args.expand === true) : null,
    paths
  }
}
