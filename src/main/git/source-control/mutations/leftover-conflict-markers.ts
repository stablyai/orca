import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { DEFAULT_GIT_MAX_BUFFER } from '../../command-runner/git-exec-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'

// Seven or more: Git widens them per path. Not =======, which underlines Markdown headings.
const MARKER_LINE = '^(<{7,}|>{7,}) '
const MARKER_LINE_RE = new RegExp(MARKER_LINE)
const MARKER_PREFIX_RE = /^(?:<+|>+)$|^(?:<{7,}|>{7,}) /

type MarkerLine = { line: string; text: string }

function isExitCodeOne(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

async function grepMarkerLines(
  worktreePath: string,
  target: string[],
  options: GitRuntimeOptions
): Promise<MarkerLine[]> {
  try {
    const { stdout } = await gitExecFileAsync(
      [
        '-c',
        'submodule.recurse=false',
        '-c',
        'grep.column=false',
        'grep',
        // A path marked -diff (often a lockfile) counts as binary, yet Git writes markers into it.
        '--text',
        '--no-color',
        '-hnE',
        '-e',
        MARKER_LINE,
        ...target
      ],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((hit) => {
        const colon = hit.indexOf(':')
        return { line: hit.slice(0, colon), text: hit.slice(colon + 1).trimEnd() }
      })
  } catch (error) {
    // Exit 1 is no match.
    if (isExitCodeOne(error)) {
      return []
    }
    throw error
  }
}

async function getWorkingTreeEncoding(
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', 'working-tree-encoding', '--', gitPath],
    gitReadOptionsForWorktree(worktreePath, options)
  )
  const encoding = stdout.split('\0')[2]
  if (
    !encoding ||
    encoding === 'set' ||
    encoding === 'unset' ||
    encoding === 'unspecified' ||
    /^utf-?8$/i.test(encoding)
  ) {
    return null
  }
  return encoding
}

function createAddedMarkerScanner(): {
  feed: (chunk: string) => void
  finish: () => MarkerLine[]
} {
  const markers: MarkerLine[] = []
  let remainder = ''
  let inHunk = false
  let lineNumber = 0
  let skippingLine = false

  const consumeLine = (line: string): void => {
    if (!inHunk) {
      if (line.startsWith('@@ ')) {
        inHunk = true
      }
      return
    }
    if (!line.startsWith('+')) {
      return
    }
    lineNumber += 1
    const content = line.slice(1)
    if (MARKER_LINE_RE.test(content)) {
      markers.push({ line: String(lineNumber), text: content.trimEnd() })
    }
  }

  const processSegment = (segment: string, endsWithNewline: boolean): void => {
    if (skippingLine) {
      if (endsWithNewline) {
        skippingLine = false
      }
      return
    }
    const line = remainder + segment
    remainder = ''
    if (endsWithNewline) {
      consumeLine(line)
      return
    }
    if (!inHunk) {
      if (line.length <= 3 ? '@@ '.startsWith(line) : line.startsWith('@@ ')) {
        remainder = line
      } else {
        skippingLine = true
      }
      return
    }
    if (line.length === 0 || line === '+') {
      remainder = line
      return
    }
    if (!line.startsWith('+')) {
      skippingLine = true
      return
    }
    if (MARKER_PREFIX_RE.test(line.slice(1))) {
      remainder = line
      return
    }
    lineNumber += 1
    skippingLine = true
  }

  return {
    feed(chunk: string): void {
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf('\n', start)
        if (newline === -1) {
          processSegment(chunk.slice(start), false)
          return
        }
        processSegment(chunk.slice(start, newline), true)
        start = newline + 1
      }
    },
    finish(): MarkerLine[] {
      if (!skippingLine && remainder.length > 0) {
        consumeLine(remainder)
        remainder = ''
      }
      return markers
    }
  }
}

// `git grep` reads raw worktree bytes, missing markers in files converted by working-tree-encoding.
// `--no-index` against /dev/null converts via Git's clean encoding path and still reads `-diff` files.
// Prefix with `./` so a file literally named `-` is not read as stdin.
async function diffEncodedMarkerLines(
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions
): Promise<MarkerLine[]> {
  const scanner = createAddedMarkerScanner()
  try {
    await gitStreamStdout(
      [
        '-c',
        'core.quotepath=false',
        'diff',
        '--no-index',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '-a',
        '-U0',
        '--',
        '/dev/null',
        `./${gitPath}`
      ],
      {
        ...gitReadOptionsForWorktree(worktreePath, options),
        maxBuffer: Number.MAX_SAFE_INTEGER,
        maxStderrBuffer: DEFAULT_GIT_MAX_BUFFER,
        onStdout: (chunk) => {
          scanner.feed(chunk)
        }
      }
    )
  } catch (error) {
    // Exit 1 is the normal result when the file is non-empty.
    if (!isExitCodeOne(error)) {
      throw error
    }
  }
  return scanner.finish()
}

function getUtf16DecoderLabel(
  bytes: Buffer,
  workingTreeEncoding: string
): 'utf-16le' | 'utf-16be' | null {
  if (bytes.length < 2 || bytes.length % 2 !== 0) {
    return null
  }
  if (
    bytes[0] === 0xff &&
    bytes[1] === 0xfe &&
    !(bytes.length >= 4 && bytes[2] === 0x00 && bytes[3] === 0x00)
  ) {
    return 'utf-16le'
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return 'utf-16be'
  }
  // Only decode BOM-less UTF-16 when raw bytes contain NULs (normal UTF-8 stages do not).
  if (!bytes.includes(0)) {
    return null
  }
  const normalized = workingTreeEncoding.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (normalized === 'utf16le' || normalized === 'utf16lebom') {
    return 'utf-16le'
  }
  if (normalized === 'utf16be' || normalized === 'utf16bebom') {
    return 'utf-16be'
  }
  return null
}

async function readEncodedStageMarkerTexts(
  worktreePath: string,
  stageOids: string[],
  workingTreeEncoding: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const texts: string[] = []
  const readOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    maxBuffer: MAX_GIT_SHOW_BYTES
  }
  for (const oid of stageOids) {
    const { stdout: raw } = await gitExecFileAsyncBuffer(
      ['cat-file', 'blob', '--', oid],
      readOptions
    )
    const label = getUtf16DecoderLabel(raw, workingTreeEncoding)
    if (!label) {
      continue
    }
    let decoded: string
    try {
      decoded = new TextDecoder(label, { fatal: true }).decode(raw)
    } catch {
      continue
    }
    if (decoded.includes('\0')) {
      continue
    }
    for (const line of decoded.split('\n')) {
      if (MARKER_LINE_RE.test(line)) {
        texts.push(line.trimEnd())
      }
    }
  }
  return texts
}

/** Lines of the worktree file with a conflict marker that no stage has as its own text. */
export async function findLeftoverConflictMarkers(
  worktreePath: string,
  pathspec: string,
  gitPath: string,
  unmergedRecord: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  let markers = await grepMarkerLines(worktreePath, ['--', pathspec], options)
  let workingTreeEncoding: string | null = null
  if (markers.length === 0) {
    workingTreeEncoding = await getWorkingTreeEncoding(worktreePath, gitPath, options)
    if (workingTreeEncoding) {
      markers = await diffEncodedMarkerLines(worktreePath, gitPath, options)
    }
  }
  if (markers.length === 0) {
    return []
  }
  const stageOids = unmergedRecord
    .split(' ')
    .slice(7, 10)
    .filter((oid) => /[^0]/.test(oid))
  const own = await grepMarkerLines(worktreePath, [...stageOids, '--'], options)
  const ownTexts = new Set(own.map(({ text }) => text))
  if (workingTreeEncoding && markers.some(({ text }) => !ownTexts.has(text))) {
    for (const text of await readEncodedStageMarkerTexts(
      worktreePath,
      stageOids,
      workingTreeEncoding,
      options
    )) {
      ownTexts.add(text)
    }
  }
  return markers.filter(({ text }) => !ownTexts.has(text)).map(({ line }) => line)
}
