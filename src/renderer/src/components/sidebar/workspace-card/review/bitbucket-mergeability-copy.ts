import type { Translate } from '@/i18n/use-translate'
import type {
  BitbucketMergeabilityCheck,
  BitbucketMergeabilityFacts
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

function checkLabel(type: string | undefined, t: Translate): string {
  switch (type) {
    case 'pullrequest_state_check':
      return t('bitbucket.mergeability.labels.state', 'Pull request state')
    case 'current_user_permission_check':
      return t('bitbucket.mergeability.labels.permission', 'Merge permissions')
    case 'git_mergeability_check':
      return t('bitbucket.mergeability.labels.git', 'Git mergeability')
    case 'standard_merge_check':
      return t('bitbucket.mergeability.labels.rule', 'Repository rule')
    case 'custom_pre_merge_check':
      return t('bitbucket.mergeability.labels.custom', 'Custom merge check')
    case 'custom_on_merge_check':
      return t('bitbucket.mergeability.labels.onMerge', 'Custom on-merge check')
    case 'merge_queue_check':
      return t('bitbucket.mergeability.labels.queue', 'Merge queue')
    case undefined:
    default:
      return t('bitbucket.mergeability.labels.unknown', 'Bitbucket merge check')
  }
}

function factLabel(key: string, t: Translate): string {
  switch (key) {
    case 'minimum_approvals':
      return t('bitbucket.mergeability.facts.minimumApprovals', 'minimum approvals')
    case 'approval_count':
      return t('bitbucket.mergeability.facts.approvalCount', 'approval count')
    case 'minimum_default_reviewer_approvals':
      return t(
        'bitbucket.mergeability.facts.minimumDefaultApprovals',
        'minimum default reviewer approvals'
      )
    case 'default_reviewer_approval_count':
      return t(
        'bitbucket.mergeability.facts.defaultApprovalCount',
        'default reviewer approval count'
      )
    case 'minimum_successful_builds':
      return t('bitbucket.mergeability.facts.minimumBuilds', 'minimum successful builds')
    case 'successful_build_count':
      return t('bitbucket.mergeability.facts.buildCount', 'successful build count')
    case 'resolved_tasks':
      return t('bitbucket.mergeability.facts.resolvedTasks', 'resolved tasks')
    case 'unresolved_task_count':
      return t('bitbucket.mergeability.facts.unresolvedTasks', 'unresolved task count')
    case 'no_changes_requested':
      return t('bitbucket.mergeability.facts.noChangesRequested', 'no changes requested')
    case 'changes_requested_count':
      return t('bitbucket.mergeability.facts.changesRequested', 'changes requested count')
    default:
      return key
  }
}

function facts(values: BitbucketMergeabilityFacts | undefined, t: Translate): string | undefined {
  if (!values || !Object.keys(values).length) {
    return undefined
  }
  return Object.entries(values)
    .map(([key, value]) =>
      t('bitbucket.mergeability.fact', '{{name}}: {{value}}', {
        name: factLabel(key, t),
        value:
          typeof value === 'boolean'
            ? value
              ? t('bitbucket.mergeability.yes', 'Yes')
              : t('bitbucket.mergeability.no', 'No')
            : String(value)
      })
    )
    .join(t('bitbucket.mergeability.factSeparator', ', '))
}

function stateLabel(state: string, t: Translate): string {
  switch (state) {
    case 'OPEN':
      return t('bitbucket.mergeability.states.open', 'Open')
    case 'DRAFT':
      return t('bitbucket.mergeability.states.draft', 'Draft')
    case 'MERGED':
      return t('bitbucket.mergeability.states.merged', 'Merged')
    case 'DECLINED':
      return t('bitbucket.mergeability.states.declined', 'Declined')
    case 'SUPERSEDED':
      return t('bitbucket.mergeability.states.superseded', 'Superseded')
    case 'ACTIVE':
      return t('bitbucket.mergeability.states.active', 'Active')
    case 'DRAINING':
      return t('bitbucket.mergeability.states.draining', 'Draining')
    case 'INACTIVE':
      return t('bitbucket.mergeability.states.inactive', 'Inactive')
    case 'UNKNOWN':
      return t('bitbucket.mergeability.states.unknown', 'Unknown')
    default:
      return state
  }
}

export function presentBitbucketMergeabilityCheck(
  check: BitbucketMergeabilityCheck,
  t: Translate
): { label: string; detail?: string } {
  const data = check.presentation
  if (!data || data.version !== 1) {
    return { label: check.label, detail: check.detail }
  }
  const label = data.name ?? (data.kind ? factLabel(data.kind, t) : checkLabel(check.type, t))
  if (check.detail) {
    return { label, detail: check.detail }
  }
  const requirement = facts(data.requirement, t)
  const observed = facts(data.observed, t)
  const policy = [
    requirement
      ? t('bitbucket.mergeability.requiredFacts', 'Required {{facts}}.', { facts: requirement })
      : '',
    observed
      ? t('bitbucket.mergeability.observedFacts', 'Current {{facts}}.', { facts: observed })
      : ''
  ]
    .filter(Boolean)
    .join(' ')
  if (policy) {
    return { label, detail: policy }
  }
  if (data.pullRequestState) {
    return { label, detail: stateLabel(data.pullRequestState, t) }
  }
  if (data.queue) {
    return {
      label,
      detail: [
        data.queue.name,
        data.queue.state ? stateLabel(data.queue.state, t) : undefined,
        data.queue.queued ? t('bitbucket.mergeability.alreadyQueued', 'Already queued') : undefined
      ]
        .filter(Boolean)
        .join(' · ')
    }
  }
  if (data.gitReason === 'conflicts') {
    return {
      label,
      detail: t(
        'bitbucket.mergeability.conflictExplanation',
        'Source and destination branches have merge conflicts.'
      )
    }
  }
  if (data.gitReason === 'merge_impossible') {
    return {
      label,
      detail: t(
        'bitbucket.mergeability.impossibleExplanation',
        'Bitbucket cannot merge these branches.'
      )
    }
  }
  return { label }
}
