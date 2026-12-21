import type { GitUnstagedRename } from '../../../../shared/git/paths/git-worktree-change'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { gitReportedPath } from '../git-pathspec'

export async function getRepoRelativePrefix(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--show-prefix'],
    gitOptionsForWorktree(worktreePath, options)
  )
  return stdout.replace(/\r?\n$/, '')
}

export async function selectedRenameSources(
  worktreePath: string,
  filePaths: readonly string[],
  repoPrefix: string,
  options: GitRuntimeOptions,
  renames: readonly GitUnstagedRename[],
  operation: 'stage' | 'discard'
): Promise<Map<string, string>> {
  const targets = new Set(
    filePaths.map((file) => repoPrefix + gitReportedPath(file, worktreePath, options))
  )
  const expected = new Map(
    renames.map(({ path, oldPath }) => [
      repoPrefix + gitReportedPath(path, worktreePath, options),
      repoPrefix + gitReportedPath(oldPath, worktreePath, options)
    ])
  )
  const originals = new Set(expected.values())
  const staged = new Set<string>()
  const sources = new Map<string, string>()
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
      if (operation === 'stage' && entry.area === 'staged') {
        if (entry.status === 'deleted' && originals.has(entry.path)) {
          staged.add(entry.path)
        }
        if (
          entry.status === 'renamed' &&
          entry.oldPath &&
          expected.get(entry.path) === entry.oldPath
        ) {
          staged.add(entry.oldPath)
        }
      }
      if (entry.area === 'unstaged' && entry.status === 'renamed' && targets.has(entry.path)) {
        if (
          !entry.indexOid ||
          !entry.oldPath?.startsWith(repoPrefix) ||
          entry.oldPath !== expected.get(entry.path)
        ) {
          throw new Error(
            'The rename changed or is outside this workspace. Refresh Source Control before trying again.'
          )
        }
        expected.delete(entry.path)
        sources.set(entry.oldPath.slice(repoPrefix.length), entry.indexOid)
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
  for (const oldPath of expected.values()) {
    if (!staged.has(oldPath)) {
      throw new Error('The rename changed. Refresh Source Control before trying again.')
    }
  }
  return sources
}
