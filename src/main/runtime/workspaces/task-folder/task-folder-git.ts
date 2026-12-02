import { runProcess } from '@orca/process-host'

export async function runTaskFolderGit(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({
    program: 'git',
    args: [...args],
    cwd
  })
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`
    throw new Error(`git ${args[0] ?? ''} failed: ${detail}`)
  }
  return result.stdout.trim()
}

export async function isTaskFolderGitDirty(checkoutPath: string): Promise<boolean> {
  const status = await runTaskFolderGit(checkoutPath, ['status', '--porcelain'])
  return status.length > 0
}

export async function taskFolderBranchExists(
  repoPath: string,
  branchName: string
): Promise<boolean> {
  const result = await runProcess({
    program: 'git',
    args: ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`],
    cwd: repoPath
  })
  return result.code === 0
}
