// Turn-scoped warnings when Claude runs a Full access or Approve for me chat in another mode.

import { randomUUID } from 'node:crypto'
import type { AgentJournalStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../../shared/agent-session/journal/agent-session-turn-notice'
import { isAgentChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentChatPermissionModeCopy } from '../../../../shared/agent-session/options/permissions/structured-agent-session-permission-option'
import { readClaudeReportedPermissionMode } from '../startup/claude-structured-init-proof'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeJournalTranslatorDeps } from '../journal/claude-journal-translator-contract'
import {
  claudeAutoFallbackReason,
  claudeBypassRefused,
  claudeFullAccessRefusalReason,
  claudeInPlan,
  type ClaudeBypassFacts
} from './claude-full-access-refusal'
import { claudeChildPermissionCut } from './claude-permission-dispatch-authority'

export const CLAUDE_REFUSAL_NOTICE_PREFIX = 'full-access-refused:claude:'
export const MAX_ANNOUNCED_PERMISSION_NOTICES = 1_000

export type ClaudeNoticeState = Pick<
  ClaudeSession,
  | 'providerSessionId'
  | 'fullAccessRefusalNoticeId'
  | 'fullAccessRefusalNotices'
  | 'permissionNoticeDedupe'
>

type ClaudeNoticeFacts = Parameters<typeof claudeInPlan>[0] & Pick<ClaudeSession, 'startupSettings'>

export type ClaudeFullAccessRefusalNotice = { id: string; body: AgentJournalStatusItem }

/** Bounded in-memory dedupe keyed by native Claude session id so a resumed session in the same
 *  process does not repeat the same fallback warning, while a fresh process can warn again. */
export class ClaudePermissionNoticeDedupe {
  private readonly announced = new Map<string, string>()

  get(nativeSessionId: string): string | undefined {
    return this.announced.get(nativeSessionId)
  }

  record(nativeSessionId: string, noticeId: string): void {
    this.announced.delete(nativeSessionId)
    this.announced.set(nativeSessionId, noticeId)
    if (this.announced.size > MAX_ANNOUNCED_PERMISSION_NOTICES) {
      const oldest = this.announced.keys().next().value
      if (oldest !== undefined) {
        this.announced.delete(oldest)
      }
    }
  }

  clearSession(nativeSessionId: string): void {
    this.announced.delete(nativeSessionId)
  }

  clear(): void {
    this.announced.clear()
  }

  get size(): number {
    return this.announced.size
  }
}

export function claudePermissionNoticeDedupeKey(
  session: Pick<ClaudeSession, 'providerSessionId'>
): string {
  return session.providerSessionId
}

export function clearClaudePermissionNoticeDedupe(
  session: Pick<
    ClaudeSession,
    'providerSessionId' | 'permissionNoticeDedupe' | 'fullAccessRefusalNoticeId'
  >
): void {
  session.fullAccessRefusalNoticeId = undefined
  const key = claudePermissionNoticeDedupeKey(session)
  if (key) {
    session.permissionNoticeDedupe?.clearSession(key)
  }
}

/** Fallback warnings belong inside an active turn (after prompt placement), never on idle open. */
export function claudeHasActiveTurn(
  session: Pick<ClaudeSession, 'translator' | 'dispatchWaiters'>
): boolean {
  return session.translator?.currentTurnId != null || (session.dispatchWaiters?.length ?? 0) > 0
}

/** The chat's permission mode for the fallback Claude accepted. */
function claudeFallbackChoice(applied: string): string {
  return (
    readClaudeReportedPermissionMode({
      type: 'system',
      subtype: 'init',
      permissionMode: applied
    }) ?? applied
  )
}

function claudeFullAccessRefusalText(session: ClaudeBypassFacts, choice: string): string {
  const running = isAgentChatPermissionMode(choice)
    ? agentChatPermissionModeCopy('claude', choice).label
    : 'its own permission settings'
  const reason = claudeFullAccessRefusalReason(session)
  const autoOff = choice === 'ask' && session.autoDisabled === true
  const autoForNow = choice === 'ask' && !autoOff && session.autoUnsettled !== undefined
  if (reason === 'settings' && autoOff) {
    return `Claude's settings turn off Full access and Approve for me (permissions.disableBypassPermissionsMode, disableAutoMode), so Claude uses ${running} instead.`
  }
  const bypass =
    reason === 'restricted'
      ? 'Claude does not allow Full access in restricted mode'
      : reason === 'not-launched'
        ? 'This Claude session was not started with Full access'
        : reason === 'started-outside'
          ? "Claude didn't start this chat in Full access"
          : "Claude's settings turn off Full access (permissions.disableBypassPermissionsMode)"
  const auto = autoOff
    ? ", and Claude's settings turn off Approve for me (disableAutoMode)"
    : autoForNow
      ? " and Approve for me isn't available right now"
      : ''
  return `${bypass}${auto}, so Claude uses ${running} instead.`
}

function claudePermissionNoticeRow(text: string): AgentJournalStatusItem {
  return {
    kind: 'status',
    tone: 'warning',
    presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
    text
  }
}

function claudeAutoRefusalNotice(session: ClaudeNoticeFacts): ClaudeFullAccessRefusalNotice | null {
  const applied = session.appliedInputOptions.get('buildPermissionMode')
  const reason = claudeAutoFallbackReason(session)
  if (
    reason === null ||
    claudeInPlan(session) ||
    (reason === 'started-outside' && session.autoDisabled === undefined && session.startupSettings)
  ) {
    return null
  }
  const reported = session.reportedOptions.reportedPermissionMode
  const settingsAsk =
    reason === 'settings' &&
    applied === undefined &&
    (reported === 'ask' ||
      (reported === undefined &&
        session.permissionModeRequests === undefined &&
        session.firstRootInit?.permissionMode === 'default'))
  if (applied !== 'default' && !settingsAsk) {
    return null
  }
  const running = agentChatPermissionModeCopy('claude', 'ask').label
  const text =
    reason === 'settings'
      ? `Claude's settings turn off Approve for me (disableAutoMode), so Claude uses ${running} instead.`
      : reason === 'for-now'
        ? `Approve for me isn't available right now, so Claude uses ${running} instead.`
        : `Claude didn't start this chat in Approve for me, so Claude uses ${running} instead.`
  return { id: `auto-${reason}:ask`, body: claudePermissionNoticeRow(text) }
}

function previousPermissionNoticeId(session: ClaudeNoticeState): string | undefined {
  const key = claudePermissionNoticeDedupeKey(session)
  return (
    (key ? session.permissionNoticeDedupe?.get(key) : undefined) ??
    session.fullAccessRefusalNoticeId
  )
}

export function claimClaudeFullAccessRefusalNotice(
  session: ClaudeSession
): ClaudeFullAccessRefusalNotice | null {
  // A settings reply or late frame after the child's cut speaks for no live child.
  if (claudeChildPermissionCut(session)) {
    return null
  }
  if (!session.initialization.startup.opened() || !claudeHasActiveTurn(session)) {
    return null
  }
  const previous = previousPermissionNoticeId(session)
  if (session.launchIntent?.permissionMode === 'auto') {
    const notice = claudeAutoRefusalNotice(session)
    // A reply after the deadline can explain the same Ask fallback already shown.
    if (notice?.id === 'auto-settings:ask' && previous === 'auto-started-outside:ask') {
      return null
    }
    return notice && claimClaudePermissionNotice(session, notice, previous)
  }
  if (!claudeBypassRefused(session) || claudeInPlan(session)) {
    return null
  }
  const applied = session.appliedInputOptions.get('buildPermissionMode')
  if (applied === undefined && session.fullAccessModeUnconfirmed) {
    return claimClaudePermissionNotice(
      session,
      {
        id: 'running:unconfirmed',
        body: claudePermissionNoticeRow(
          "Full access is off, and Claude hasn't confirmed which approval mode it uses."
        )
      },
      previous
    )
  }
  if (applied === undefined || applied === 'bypassPermissions') {
    return null
  }
  const choice = claudeFallbackChoice(applied)
  const auto =
    choice !== 'ask'
      ? ''
      : session.autoDisabled === true
        ? ':auto-off'
        : session.autoUnsettled !== undefined
          ? ':auto-for-now'
          : ''
  const id = `${claudeFullAccessRefusalReason(session)}:${choice}${auto}`
  return claimClaudePermissionNotice(
    session,
    {
      id,
      body: claudePermissionNoticeRow(claudeFullAccessRefusalText(session, choice))
    },
    previous
  )
}

function claimClaudePermissionNotice(
  session: ClaudeNoticeState,
  notice: ClaudeFullAccessRefusalNotice,
  previous: string | undefined
): ClaudeFullAccessRefusalNotice | null {
  if (notice.id === previous) {
    return null
  }
  const notices = (session.fullAccessRefusalNotices ??= { process: randomUUID(), count: 0 })
  session.fullAccessRefusalNoticeId = notice.id
  const key = claudePermissionNoticeDedupeKey(session)
  if (key) {
    session.permissionNoticeDedupe?.record(key, notice.id)
  }
  notices.count += 1
  return {
    id: `${notices.process}:${notices.count}:${notice.id}`,
    body: notice.body
  }
}

/** Checked on every root frame; writes only the warning the chat is due. The scope is read only
 *  when one is due: building it per streamed delta was a measurable share of main's chat work. */
export function journalClaudeFullAccessRefusal(
  deps: Pick<ClaudeJournalTranslatorDeps, 'sink' | 'fullAccessRefusalNotice'>,
  turnScope: () => AgentJournalTurnScope
): void {
  const notice = deps.fullAccessRefusalNotice?.()
  if (!notice) {
    return
  }
  deps.sink.appendItem(
    { provider: 'orca', clientMessageId: `${CLAUDE_REFUSAL_NOTICE_PREFIX}${notice.id}` },
    notice.body,
    { turnScope: turnScope() }
  )
  deps.sink.publish()
}

export function journalClaudeSessionPermissionNotice(
  session: ClaudeSession,
  turnScope: AgentJournalTurnScope = session.translator?.currentTurnScope() ?? { kind: 'thread' }
): void {
  if (session.events && session.delivery.ready) {
    journalClaudeFullAccessRefusal(
      {
        sink: session.events,
        fullAccessRefusalNotice: () => claimClaudeFullAccessRefusalNotice(session)
      },
      () => turnScope
    )
  }
}
