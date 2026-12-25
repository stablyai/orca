import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

// Seven or more: Git widens them per path. Not =======, which underlines Markdown headings.
const MARKER_LINE = '^(<{7,}|>{7,}) '

async function grepMarkerLines(
  worktreePath: string,
  target: string[],
  options: GitRuntimeOptions
): Promise<{ line: string; text: string }[]> {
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
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return []
    }
    throw error
  }
}

/** Lines of the worktree file with a conflict marker that no stage has as its own text. */
export async function findLeftoverConflictMarkers(
  worktreePath: string,
  pathspec: string,
  unmergedRecord: string,
  options: GitRuntimeOptions
): Promise<string[]> {
  const markers = await grepMarkerLines(worktreePath, ['--', pathspec], options)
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
