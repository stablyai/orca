import { runProcess } from '@orca/process-host'

const HEAD_REVISION = /^(?:(?:HEAD|@)(?:$|[~^])|(?:HEAD)?@\{)/

/** HEAD is the commit of the caller's folder; the host would read it in the project's main checkout. */
export async function resolveCallerHeadBaseBranch(
  baseBranch: string | undefined,
  cwd: string
): Promise<string | undefined> {
  // ORCA_CLI_CWD names a folder on an SSH host or in WSL, which this Git cannot read.
  if (!baseBranch || !HEAD_REVISION.test(baseBranch) || process.env.ORCA_CLI_CWD) {
    return baseBranch
  }
  const readGit = async (...args: string[]): Promise<string> =>
    (await runProcess({ program: 'git', args, cwd })).stdout.trim()
  const isHeadItself = baseBranch === 'HEAD' || baseBranch === '@'
  return (
    (isHeadItself && (await readGit('symbolic-ref', '--quiet', 'HEAD'))) ||
    (await readGit('rev-parse', '--verify', '--quiet', `${baseBranch}^{commit}`)) ||
    baseBranch
  )
}
