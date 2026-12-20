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
  options: GitRuntimeOptions
): Promise<void> {
  const targets = new Set(
    filePaths.map((file) => repoPrefix + gitReportedPath(file, worktreePath, options))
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
      if (
        entry.area === 'unstaged' &&
        entry.status === 'renamed' &&
        entry.oldPath?.startsWith(repoPrefix) &&
        targets.has(entry.path)
      ) {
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
  if (sources.length) {
    // Without --force, checkout-index preserves a recreated source and refuses before the new file is removed.
    await gitExecFileAsync(['checkout-index', '-z', '--stdin'], {
      ...gitOptions,
      stdin: encodeGitPathspecs(sources)
    })
  }
}
