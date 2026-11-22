// The publish policy a cloud bot is created or edited with (DESIGN 7.1). The one place that knows
// the wire's names, so a rename in the C1 draft lands here only.
import type { PublishPolicyInput } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import type { PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'

export type CloudBotPublishDraft = {
  /** The bot opens the PR itself, or waits for an approval in Orca. */
  approval: boolean
  draft: boolean
  merge: boolean
  mergeMethod: 'squash' | 'merge' | 'rebase'
  requireDifferentApprover: boolean
}

export const DEFAULT_PUBLISH_DRAFT: CloudBotPublishDraft = {
  approval: false,
  draft: true,
  merge: false,
  mergeMethod: 'squash',
  requireDifferentApprover: false
}

/** A merging PR is opened ready for review: GitHub never auto-merges a draft. */
export function publishPolicyInput(draft: CloudBotPublishDraft): PublishPolicyInput {
  return {
    mode: draft.approval ? 'approval_required' : 'auto',
    prState: draft.merge ? 'ready' : draft.draft ? 'draft' : 'ready',
    merge: {
      mode: draft.merge ? 'when_green' : 'off',
      method: draft.mergeMethod,
      via: 'github_auto_merge'
    },
    approverMustDiffer: draft.requireDifferentApprover
  }
}

export function publishDraftOf(publish: PolicyView['publish']): CloudBotPublishDraft {
  const method = publish.merge.method
  return {
    approval: publish.mode === 'approval_required',
    draft: publish.prState !== 'ready',
    merge: publish.merge.mode === 'when_green',
    mergeMethod: method === 'merge' || method === 'rebase' ? method : 'squash',
    requireDifferentApprover: publish.approverMustDiffer
  }
}
