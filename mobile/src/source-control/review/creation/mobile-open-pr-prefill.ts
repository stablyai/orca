import type { MobileGitStatusHostPayload as MobileGitStatusResult } from '../../git/git-status-reply-schema'

export function getMobilePrEligibilityReadiness(status: MobileGitStatusResult | null): {
  hasUncommittedChanges?: boolean
  hasUpstream?: boolean
  ahead?: number
  behind?: number
} {
  if (!status) {
    return {}
  }
  const up = status?.upstreamStatus
  const upstreamReadiness = up
    ? {
        hasUpstream: up.hasUpstream,
        ahead: up.ahead,
        behind: up.behind
      }
    : {}
  return {
    hasUncommittedChanges: (status.entries?.length ?? 0) > 0,
    ...upstreamReadiness
  }
}
