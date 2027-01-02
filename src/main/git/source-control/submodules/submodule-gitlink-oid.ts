import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath, literalPathspec } from '../git-pathspec'

/** The text `git diff` shows for a gitlink side. */
export function subprojectCommitText(oid: string): string {
  return `Subproject commit ${oid}\n`
}

export async function readGitlinkOidFromTree(
  worktreePath: string,
  ref: string,
  submodulePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['ls-tree', ref, '--', literalPathspec(submodulePath, worktreePath, options)],
      gitOptionsForWorktree(worktreePath, options)
    )
    return stdout.match(/^160000 commit ([0-9a-f]+)\t/m)?.[1] ?? ''
  } catch {
    return ''
  }
}

export async function readGitlinkOidFromIndex(
  worktreePath: string,
  submodulePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  try {
    return await readGitlinkOidFromIndexStrict(worktreePath, submodulePath, options)
  } catch {
    return ''
  }
}

/** Empty proves no stage-zero gitlink at this exact path; command failures remain errors. */
export async function readGitlinkOidFromIndexStrict(
  worktreePath: string,
  submodulePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    ['ls-files', '-s', '-z', '--', literalPathspec(submodulePath, worktreePath, options)],
    gitOptionsForWorktree(worktreePath, options)
  )
  const expectedPath = gitReportedPath(submodulePath, worktreePath, options)
  for (const entry of stdout.split('\0')) {
    const match = entry.match(/^160000 ([0-9a-f]+) 0\t([\s\S]*)$/)
    if (match?.[2] === expectedPath) {
      return match[1]
    }
  }
  return ''
}

export async function readWorkingSubmoduleHead(
  submoduleWorktreePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['-c', 'safe.bareRepository=explicit', 'rev-parse', 'HEAD'],
      gitOptionsForWorktree(submoduleWorktreePath, options)
    )
    return stdout.trim()
  } catch {
    return ''
  }
}

/** Empty is a successful parent-repository probe, not a failed read of a nested checkout. */
export async function readWorkingSubmoduleHeadAtRoot(
  submoduleWorktreePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    [
      '-c',
      'safe.bareRepository=explicit',
      'rev-parse',
      '--show-prefix',
      '--verify',
      'HEAD^{commit}'
    ],
    gitOptionsForWorktree(submoduleWorktreePath, options)
  )
  const lines = stdout.replace(/\r/g, '').replace(/\n$/, '').split('\n')
  const oid = lines.pop() ?? ''
  if (lines.length === 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) {
    throw new Error('Git did not return a valid submodule HEAD.')
  }
  return lines.join('\n') === '' ? oid : ''
}
