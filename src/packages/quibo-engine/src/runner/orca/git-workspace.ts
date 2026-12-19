import type { Exec } from './orca-cli'

/** True only when git proves nothing in the workspace would be lost by removing it. */
export async function isFullyPushed(exec: Exec, workspacePath: string): Promise<boolean> {
  const status = await exec(
    'git',
    ['status', '--porcelain', '--untracked-files=all'],
    workspacePath
  )
  if (status.code !== 0 || status.stdout.trim() !== '') {
    return false
  }
  const unpushed = await exec(
    'git',
    ['rev-list', '--count', 'HEAD', '--not', '--remotes'],
    workspacePath
  )
  return unpushed.code === 0 && unpushed.stdout.trim() === '0'
}

/** Plain push of the ticket branch; never forced. */
export async function pushBranch(
  exec: Exec,
  workspacePath: string,
  remote: string,
  branch: string
): Promise<boolean> {
  const push = await exec('git', ['push', remote, `HEAD:refs/heads/${branch}`], workspacePath)
  return push.code === 0
}
