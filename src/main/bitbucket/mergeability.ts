import type { BitbucketPullRequestInfo } from './pull-request-mappers'
import type {
  BitbucketMergeability,
  BitbucketMergeabilityFacts
} from '../../shared/source-control/hosted-review/hosted-review-contracts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function providerText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function facts(value: unknown): BitbucketMergeabilityFacts | undefined {
  const data = record(value)
  if (!data) {
    return undefined
  }
  const result: BitbucketMergeabilityFacts = {}
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
      Object.defineProperty(result, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return Object.keys(result).length ? result : undefined
}

const checkTypes = new Set([
  'pullrequest_state_check',
  'current_user_permission_check',
  'git_mergeability_check',
  'standard_merge_check',
  'custom_pre_merge_check',
  'custom_on_merge_check',
  'merge_queue_check'
])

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
    if (!checkTypes.has(type) || !['PASSED', 'FAILED', 'PENDING', 'SKIPPED'].includes(status)) {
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
    const name = providerText(definition?.name)
    const detail = providerText(raw.message)
    const conflicts = type === 'git_mergeability_check' && raw.reason === 'conflicts'
    if (type === 'git_mergeability_check' && raw.reason !== 'clean' && !raw.blocking) {
      complete = false
    }
    const queue = record(raw.merge_queue)
    const requirement = facts(raw.requirement)
    const observed = facts(raw.observed)
    checks.push({
      type,
      label: name ?? kind ?? type,
      ...(detail ? { detail } : {}),
      blocking: raw.blocking,
      status,
      conflicts,
      presentation: {
        version: 1,
        ...(name ? { name } : {}),
        ...(kind ? { kind } : {}),
        ...(requirement ? { requirement } : {}),
        ...(observed ? { observed } : {}),
        ...(type === 'git_mergeability_check' && text(raw.reason)
          ? { gitReason: text(raw.reason) }
          : {}),
        ...(type === 'pullrequest_state_check' && text(raw.state)
          ? { pullRequestState: text(raw.state) }
          : {}),
        ...(type === 'merge_queue_check' && queue
          ? {
              queue: {
                ...(providerText(queue.name) ? { name: providerText(queue.name) } : {}),
                ...(text(queue.state) ? { state: text(queue.state) } : {}),
                ...(typeof raw.queued === 'boolean' ? { queued: raw.queued } : {})
              }
            }
          : {})
      }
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
