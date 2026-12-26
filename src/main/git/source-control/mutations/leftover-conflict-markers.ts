import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { DEFAULT_GIT_MAX_BUFFER } from '../../command-runner/git-exec-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  type MarkerLine,
  createAddedMarkerScanner,
  createStageBlobMarkerDecoder
} from './encoded-conflict-marker-scan'

// Seven or more: Git widens them per path. Not =======, which underlines Markdown headings.
const MARKER_LINE = '^(<{7,}|>{7,}) '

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

async function readEncodedStageMarkerTexts(
  worktreePath: string,
  stageOids: string[],
  workingTreeEncoding: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const texts: string[] = []
  const streamOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    maxBuffer: Number.MAX_SAFE_INTEGER,
    maxStderrBuffer: DEFAULT_GIT_MAX_BUFFER
  }
  for (const oid of stageOids) {
    const decoder = createStageBlobMarkerDecoder(workingTreeEncoding)
    await gitStreamStdout(['cat-file', 'blob', '--', oid], {
      ...streamOptions,
      onStdout: () => {},
      onStdoutBuffer: (chunk) => decoder.feed(chunk)
    })
    for (const text of decoder.finish()) {
      texts.push(text)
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
