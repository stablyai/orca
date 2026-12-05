import type {
  GitCommitIdentityPreview,
  GitCommitPerson
} from '../../../../shared/git/identity/git-commit-identity-preview'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'

function parseGitIdent(output: string): GitCommitPerson | null {
  const match = /^([^<>\r\n]+) <([^<>\r\n]*)> -?\d+ [+-]\d{4}\r?\n?$/.exec(output)
  return match ? { name: match[1], email: match[2] } : null
}

function isMissingIdentity(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 128 &&
    /^(?:Author|Committer) identity unknown\r?$/m.test(readGitCommandFailureStderr(error) ?? '')
  )
}

export async function readCommitIdentity(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<GitCommitIdentityPreview> {
  const gitOptions = {
    ...gitOptionsForWorktree(worktreePath, options),
    // A login shell can set identity variables for WSL commits.
    useWslLoginEnvironment: true,
    timeout: 5_000
  } as const
  const [author, committer] = await Promise.allSettled([
    gitExecFileAsync(['var', 'GIT_AUTHOR_IDENT'], gitOptions),
    gitExecFileAsync(['var', 'GIT_COMMITTER_IDENT'], gitOptions)
  ])
  if (
    (author.status === 'rejected' && isMissingIdentity(author.reason)) ||
    (committer.status === 'rejected' && isMissingIdentity(committer.reason))
  ) {
    return { status: 'missing' }
  }
  if (author.status === 'fulfilled' && committer.status === 'fulfilled') {
    const authorIdent = parseGitIdent(author.value.stdout)
    const committerIdent = parseGitIdent(committer.value.stdout)
    if (authorIdent && committerIdent) {
      return { status: 'ready', author: authorIdent, committer: committerIdent }
    }
  }
  return { status: 'unavailable' }
}
