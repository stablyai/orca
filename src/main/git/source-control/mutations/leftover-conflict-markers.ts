import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

// Seven or more: Git widens them per path. Not =======, which underlines Markdown headings.
const MARKER_LINE = '^(<{7,}|>{7,}) '
const MARKER_LINE_RE = new RegExp(MARKER_LINE)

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

async function hasWorkingTreeEncoding(
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    ['check-attr', '-z', 'working-tree-encoding', '--', gitPath],
    gitReadOptionsForWorktree(worktreePath, options)
  )
  const encoding = stdout.split('\0')[2]
  return Boolean(
    encoding &&
    encoding !== 'set' &&
    encoding !== 'unset' &&
    encoding !== 'unspecified' &&
    !/^utf-?8$/i.test(encoding)
  )
}

function parseAddedMarkerLines(diff: string): MarkerLine[] {
  const markers: MarkerLine[] = []
  let lineNumber = 0
  let inHunk = false
  for (const line of diff.split('\n')) {
    if (!inHunk) {
      if (line.startsWith('@@ ')) {
        inHunk = true
      }
      continue
    }
    if (!line.startsWith('+')) {
      continue
    }
    lineNumber += 1
    const content = line.slice(1)
    if (MARKER_LINE_RE.test(content)) {
      markers.push({ line: String(lineNumber), text: content.trimEnd() })
    }
  }
  return markers
}

// `git grep` reads raw worktree bytes, missing markers in files converted by working-tree-encoding.
// `--no-index` against /dev/null converts via Git's clean encoding path and still reads `-diff` files.
async function diffEncodedMarkerLines(
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions
): Promise<MarkerLine[]> {
  let diff = ''
  try {
    const { stdout } = await gitExecFileAsync(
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
        gitPath
      ],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    diff = stdout
  } catch (error) {
    // Exit 1 is the normal result when the file is non-empty.
    if (
      isExitCodeOne(error) &&
      typeof error === 'object' &&
      error !== null &&
      'stdout' in error &&
      typeof error.stdout === 'string'
    ) {
      diff = error.stdout
    } else {
      throw error
    }
  }
  return parseAddedMarkerLines(diff)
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
  if (markers.length === 0 && (await hasWorkingTreeEncoding(worktreePath, gitPath, options))) {
    markers = await diffEncodedMarkerLines(worktreePath, gitPath, options)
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
  return markers.filter(({ text }) => !ownTexts.has(text)).map(({ line }) => line)
}
