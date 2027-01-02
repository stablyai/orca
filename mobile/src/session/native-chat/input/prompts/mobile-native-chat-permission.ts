import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject
} from '#shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { ChatApproval } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'

export type MobileChatPermission = ChatApproval & {
  /** Structured prompt identity, present only when the host can cancel it exactly. */
  prompt?: { itemId: string; expectedRevision: number }
  /** The journal item's producing subagent; null for the session's own agent, absent when unknown. */
  subagentId?: string | null
  /** The decline option (its journal id) that also takes words typed for `agentLabel`. */
  declineWords?: { optionId: string; agentLabel: string }
  /** Host prompt cancel only dismisses this approval without stopping the turn. */
  cancelDismissesOnly?: true
  /** Where a chat keeps this prompt's unsent note. */
  draftKey?: string
}

/** One per occurrence: options re-aim, and host support is unknown while the phone reconnects. */
export function mobileChatPermissionKey(permission: MobileChatPermission): string {
  return JSON.stringify({ ...permission, options: undefined, cancelDismissesOnly: undefined })
}

export type PermissionOption = MobileChatPermission['options'][number]

type TwoButtonApprovalSplit = {
  allow: PermissionOption
  session: PermissionOption
  deny: PermissionOption
  stopOption?: PermissionOption
}

export function isApprovalStopOption(option: PermissionOption): boolean {
  return (
    option.intent === undefined &&
    !option.declines &&
    structuredApprovalOptionId(option.send) === 'cancel'
  )
}

/** Matches only the standard allow / allow-for-session / deny (+ optional Codex cancel) shape. */
export function splitTwoButtonApproval(
  permission: MobileChatPermission
): TwoButtonApprovalSplit | null {
  if (
    isPlanApprovalSubject(permission.subject) ||
    isUrlApprovalSubject(permission.subject) ||
    isNewerApprovalSubject(permission.subject) ||
    permission.neutralOptions ||
    permission.startupDialog ||
    (permission.options.length !== 3 && permission.options.length !== 4)
  ) {
    return null
  }
  const match = (opt: PermissionOption, intent: string, ids: readonly string[]) =>
    opt.intent === intent ||
    (opt.intent === undefined && ids.includes(structuredApprovalOptionId(opt.send) ?? ''))
  let allow: PermissionOption | undefined
  let session: PermissionOption | undefined
  let deny: PermissionOption | undefined
  let stopOption: PermissionOption | undefined
  for (const opt of permission.options) {
    if (!allow && match(opt, 'allow_once', ['allow', 'accept'])) {
      allow = opt
    } else if (!session && match(opt, 'allow_always', ['allowForSession', 'acceptForSession'])) {
      session = opt
    } else if (!deny && match(opt, 'reject_once', ['deny', 'decline'])) {
      deny = opt
    } else if (!stopOption && isApprovalStopOption(opt)) {
      stopOption = opt
    } else {
      return null
    }
  }
  return allow && session && deny ? { allow, session, deny, stopOption } : null
}

/** The card's send lock: an accepted answer holds until the host retires the card, and a
 *  structured occurrence's lock follows it as the card moves between the chat and the drawer. */
export function permissionSendLock(permission: MobileChatPermission): {
  holdAccepted: true
  holdKey?: string
} {
  const { prompt } = permission
  return prompt
    ? { holdAccepted: true, holdKey: `${prompt.itemId}@${prompt.expectedRevision}` }
    : { holdAccepted: true }
}
