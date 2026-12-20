import type { GitUnstagedRename } from '../../../../shared/git/paths/git-worktree-change'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { gitReportedPath } from '../git-pathspec'

export async function restoreUnstagedRenameSources(
  worktreePath: string,
  filePaths: readonly string[],
  repoPrefix: string,
  options: GitRuntimeOptions,
  renames: readonly GitUnstagedRename[]
): Promise<void> {
  const targets = new Set(
    filePaths.map((file) => repoPrefix + gitReportedPath(file, worktreePath, options))
  )
  const expected = new Map(
    renames.map(({ path, oldPath }) => [
      repoPrefix + gitReportedPath(path, worktreePath, options),
      repoPrefix + gitReportedPath(oldPath, worktreePath, options)
    ])
  )
  const sources: string[] = []
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  // Git pairs a rename only when it sees both sides. Keep just the selected sources between chunks.
  let carry = ''
  const collect = (chunk: string): void => {
    const text = carry + chunk
    const end = text.lastIndexOf('\n') + 1
    carry = text.slice(end)
    const parser = new StatusPorcelainParser()
    parser.update(text.slice(0, end), 0)
    for (const entry of parser.entries) {
      if (entry.area === 'unstaged' && entry.status === 'renamed' && targets.has(entry.path)) {
        if (!entry.oldPath?.startsWith(repoPrefix) || entry.oldPath !== expected.get(entry.path)) {
          throw new Error(
            'The rename changed or is outside this workspace. Refresh Source Control before discarding.'
          )
        }
        expected.delete(entry.path)
        sources.push(entry.oldPath.slice(repoPrefix.length))
      }
    }
  }
  await gitStreamStdout(
    [
      '-c',
      'core.quotePath=false',
      '-c',
      'status.relativePaths=false',
      'status',
      '--porcelain=v2',
      '--untracked-files=no',
      '--ignore-submodules=all'
    ],
    { ...gitOptions, maxBuffer: Number.MAX_SAFE_INTEGER, onStdout: collect }
  )
  if (carry) {
    collect('\n')
  }
  if (expected.size) {
    throw new Error('The rename changed. Refresh Source Control before discarding.')
  }
  if (sources.length) {
    // Without --force, checkout-index preserves a recreated source and refuses before the new file is removed.
    await gitExecFileAsync(['checkout-index', '-z', '--stdin'], {
      ...gitOptions,
      stdin: encodeGitPathspecs(sources)
    })
  }
}
