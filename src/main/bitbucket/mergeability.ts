import type { BitbucketPullRequestInfo } from './pull-request-mappers'
import type { BitbucketMergeability } from '../../shared/source-control/hosted-review/hosted-review-contracts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function facts(value: unknown): string | undefined {
  const data = record(value)
  if (!data) {
    return undefined
  }
  const entries = Object.entries(data).filter(
    ([, value]) =>
      typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string'
  )
  return entries.length
    ? entries.map(([key, value]) => `${key.replaceAll('_', ' ')}: ${String(value)}`).join(', ')
    : undefined
}

const labels: Record<string, string> = {
  pullrequest_state_check: 'Pull request state',
  current_user_permission_check: 'Merge permissions',
  git_mergeability_check: 'Git mergeability',
  standard_merge_check: 'Repository rule',
  custom_pre_merge_check: 'Custom merge check',
  custom_on_merge_check: 'Custom on-merge check',
  merge_queue_check: 'Merge queue'
}

export function parseBitbucketMergeability(value: unknown): BitbucketMergeability {
  const data = record(value)
  const values = Array.isArray(data?.values) ? data.values : []
  let complete = Array.isArray(data?.values) && values.length > 0 && !data?.next
  if (typeof data?.size === 'number' && data.size !== values.length) {
    complete = false
  }
  const types = new Set<string>()
  const checks: BitbucketMergeability['checks'] = []
  for (const value of values) {
    const raw = record(value)
    const type = text(raw?.type) ?? 'unknown_check'
    const status = text(raw?.status) ?? 'UNKNOWN'
    if (!raw || typeof raw.blocking !== 'boolean') {
      complete = false
      continue
    }
    if (
      types.has(type) &&
      [
        'pullrequest_state_check',
        'current_user_permission_check',
        'git_mergeability_check'
      ].includes(type)
    ) {
      complete = false
    }
    types.add(type)
    if (
      (status === 'PASSED' && raw.blocking) ||
      (status === 'FAILED' && raw.required === true && !raw.blocking)
    ) {
      complete = false
    }
    if (
      type === 'git_mergeability_check' &&
      ((status === 'PASSED' && raw.reason !== 'clean') ||
        (raw.reason === 'clean' && status !== 'PASSED'))
    ) {
      complete = false
    }
    if (
      type === 'standard_merge_check' &&
      (!record(raw.check) ||
        !text(record(raw.check)?.kind) ||
        !record(raw.requirement) ||
        !record(raw.observed))
    ) {
      complete = false
    }
    if (
      (type === 'custom_pre_merge_check' || type === 'custom_on_merge_check') &&
      !text(record(raw.check)?.name)
    ) {
      complete = false
    }
    if (typeof raw.required !== 'boolean') {
      complete = false
    }
    if (
      type === 'git_mergeability_check' &&
      raw.reason !== 'clean' &&
      raw.reason !== 'conflicts' &&
      raw.reason !== 'merge_impossible'
    ) {
      complete = false
    }
    if (
      !Object.hasOwn(labels, type) ||
      !['PASSED', 'FAILED', 'PENDING', 'SKIPPED'].includes(status)
    ) {
      complete = false
    }
    if (raw.required !== false && (status === 'PENDING' || status === 'SKIPPED')) {
      complete = false
    }
    if (
      type === 'pullrequest_state_check' &&
      (!text(raw.state) || (status === 'PASSED' && raw.state !== 'OPEN'))
    ) {
      complete = false
    }
    if (
      type === 'merge_queue_check' &&
      (typeof raw.queued !== 'boolean' || !record(raw.merge_queue))
    ) {
      complete = false
    }
    const definition = record(raw.check)
    const kind = text(definition?.kind)
    const name = text(definition?.name)
    const conflicts = type === 'git_mergeability_check' && raw.reason === 'conflicts'
    const requirement = facts(raw.requirement)
    const observed = facts(raw.observed)
    const policyDetail = [
      requirement ? `Required ${requirement}.` : '',
      observed ? `Current ${observed}.` : ''
    ]
      .filter(Boolean)
      .join(' ')
    const queue = record(raw.merge_queue)
    const context =
      type === 'pullrequest_state_check'
        ? text(raw.state)
        : type === 'merge_queue_check'
          ? [
              text(queue?.name),
              text(queue?.state),
              raw.queued === true ? 'Already queued' : undefined
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined
    const detail =
      text(raw.message) ??
      (policyDetail || undefined) ??
      (context || undefined) ??
      (conflicts
        ? 'Source and destination branches have merge conflicts.'
        : type === 'git_mergeability_check' && raw.reason === 'merge_impossible'
          ? 'Bitbucket cannot merge these branches.'
          : undefined)
    checks.push({
      type,
      label:
        name ??
        (kind ? kind.replaceAll('_', ' ') : Object.hasOwn(labels, type) ? labels[type] : type),
      ...(detail ? { detail } : {}),
      blocking: raw.blocking,
      status,
      conflicts
    })
  }
  // A partial response cannot establish readiness, even when its visible checks pass.
  if (
    !['pullrequest_state_check', 'current_user_permission_check', 'git_mergeability_check'].every(
      (type) => types.has(type)
    )
  ) {
    complete = false
  }
  return {
    state: checks.some((check) => check.blocking) ? 'blocked' : complete ? 'clear' : 'unknown',
    complete,
    checks
  }
}

export function withBitbucketMergeability(
  pr: BitbucketPullRequestInfo,
  data: unknown
): BitbucketPullRequestInfo {
  const bitbucketMergeability = parseBitbucketMergeability(data)
  return {
    ...pr,
    bitbucketMergeability,
    mergeable: bitbucketMergeability.checks.some((check) => check.conflicts)
      ? 'CONFLICTING'
      : bitbucketMergeability.state === 'clear'
        ? 'MERGEABLE'
        : 'UNKNOWN'
  }
}
