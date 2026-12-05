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

/** Resolves the first existing commit ref for a TaskFolder member, preferring explicit override -> requested base -> member default (with remote prefix). */
export async function resolveTaskFolderMemberBaseRef(args: {
  repoPath: string
  memberOverrideBase?: string
  requestedBaseBranch?: string
  memberDefaultBase?: string
  memberDefaultRemote?: string
}): Promise<string | undefined> {
  const remote = args.memberDefaultRemote?.trim()
  const expand = (ref: string | undefined): string[] => {
    const trimmed = ref?.trim()
    if (!trimmed) {
      return []
    }
    return remote && !trimmed.includes('/') ? [`${remote}/${trimmed}`, trimmed] : [trimmed]
  }
  const candidates = [
    ...expand(args.memberOverrideBase),
    ...expand(args.requestedBaseBranch),
    ...expand(args.memberDefaultBase)
  ]
  for (const ref of candidates) {
    try {
      await runTaskFolderGit(args.repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
      return ref
    } catch {
      // Try next candidate or fall back to HEAD.
    }
  }
  return undefined
}
