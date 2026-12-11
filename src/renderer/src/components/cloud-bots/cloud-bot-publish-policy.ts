// The publish policy a cloud bot is created or edited with (DESIGN 7.1). The one place that knows
// the wire's names, so a rename in the C1 draft lands here only.
import type {
  PolicyView,
  PublishPolicyInput
} from '../../../../shared/cloud-bots/cloud-bots-policy-wire'

export type CloudBotPublishDraft = {
  /** The bot opens the PR itself, or waits for an approval in Orca. */
  approval: boolean
  draft: boolean
  /** A standing merge intent for the bot's base branch: merge once GitHub's rules pass. */
  merge: boolean
  mergeMethod: 'squash' | 'merge' | 'rebase'
  /** Teammates holding `merge` can ask for a merge in the thread. */
  chatMerges: boolean
  requireDifferentApprover: boolean
}

export const DEFAULT_PUBLISH_DRAFT: CloudBotPublishDraft = {
  approval: false,
  draft: true,
  merge: false,
  mergeMethod: 'squash',
  chatMerges: false,
  requireDifferentApprover: false
}

/** A PR that merges on its own opens ready for review: a draft never merges. */
export function publishPolicyInput(
  draft: CloudBotPublishDraft,
  baseBranch: string
): PublishPolicyInput {
  return {
    mode: draft.approval ? 'approval_required' : 'auto',
    prState: draft.merge || !draft.draft ? 'ready' : 'draft',
    merge: {
      standing: draft.merge ? 'when_ready' : 'off',
      bases: draft.merge && baseBranch ? [baseBranch] : [],
      method: draft.mergeMethod,
      allowChatIntents: draft.chatMerges
    },
    requireDifferentApprover: draft.requireDifferentApprover
  }
}

export function publishDraftOf(publish: PolicyView['publish']): CloudBotPublishDraft {
  const method = publish.merge.method
  return {
    approval: publish.mode === 'approval_required',
    draft: publish.prState !== 'ready',
    merge: publish.merge.standing === 'when_ready',
    mergeMethod: method === 'merge' || method === 'rebase' ? method : 'squash',
    chatMerges: publish.merge.allowChatIntents,
    requireDifferentApprover: publish.requireDifferentApprover
  }
}

export function samePublishDraft(a: CloudBotPublishDraft, b: CloudBotPublishDraft): boolean {
  return (
    a.approval === b.approval &&
    a.draft === b.draft &&
    a.merge === b.merge &&
    a.mergeMethod === b.mergeMethod &&
    a.chatMerges === b.chatMerges &&
    a.requireDifferentApprover === b.requireDifferentApprover
  )
}

/**
 * Launch (DESIGN 9, COMPAT-GAPS row 10): "Ask for approval before opening a PR" (`approval_required`)
 * is hidden. A renderer switch, not a wire flag: the server still accepts the mode.
 */
export const CLOUD_BOT_APPROVAL_TOGGLE_AT_LAUNCH = false

/**
 * Whether the approval toggle shows: at launch only for a bot whose saved policy already has it on,
 * so a configure holder can turn it off. A saved policy is never changed behind their back.
 */
export function showApprovalToggle(savedApproval: boolean): boolean {
  return CLOUD_BOT_APPROVAL_TOGGLE_AT_LAUNCH || savedApproval
}
