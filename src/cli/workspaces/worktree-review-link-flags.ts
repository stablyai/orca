import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeLinkFlagValue } from './worktree-link-flag-value'
import { getOptionalGitLabLinkFlag } from './worktree-gitlab-link'

type ReviewTargetLinks = {
  linkedIssue: number | null | undefined
  linkedPR?: number | null
  linkedGitLabIssue?: number | null
  linkedGitLabMR?: number | null
}

// Only set may clear a link; create uses non-nullable flags.
export function getReviewTargetLinkFlags(
  flags: Map<string, string | boolean>,
  options: { nullable?: boolean } = {}
): ReviewTargetLinks {
  // Why: `--issue ""` (e.g. an empty shell variable) has always been a no-op; keep it one.
  const linkedIssue =
    flags.get('issue') === ''
      ? undefined
      : getOptionalGitHubNumberFlag(flags, 'issue', {
          allowNull: options.nullable,
          createHint: 'a positive issue number'
        })
  const linkedPR = getOptionalGitHubNumberFlag(flags, 'pr', {
    allowNull: options.nullable,
    createHint: 'a positive pull request number'
  })
  const linkedGitLabIssue = getOptionalGitLabLinkFlag(flags, 'issue', {
    allowNull: options.nullable
  })
  const linkedGitLabMR = getOptionalGitLabLinkFlag(flags, 'mr', { allowNull: options.nullable })
  return {
    linkedIssue,
    ...(linkedPR === undefined ? {} : { linkedPR }),
    ...(linkedGitLabIssue === undefined ? {} : { linkedGitLabIssue }),
    ...(linkedGitLabMR === undefined ? {} : { linkedGitLabMR })
  }
}

function getOptionalGitHubNumberFlag(
  flags: Map<string, string | boolean>,
  name: string,
  options: { allowNull?: boolean; createHint: string }
): number | null | undefined {
  const value = getOptionalWorktreeLinkFlagValue(flags, name, options)
  if (value == null) {
    return value
  }
  const number = Number(value)
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(number) || number <= 0) {
    throw new RuntimeClientError('invalid_argument', `Pass a positive safe integer for --${name}.`)
  }
  return number
}
