import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
// A note Orca writes into a conversation: its clients show it, its agent is never sent it.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalPlainStatusItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../shared/agent-session/journal/agent-session-turn-notice'
import {
  automaticSwitchMovedToSentence,
  automaticSwitchNoteClientMessageId
} from '../../../shared/agent-session/journal/automatic-switch-note'
import { automaticSwitchCutIdentity } from '../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult
} from '../../providers/accounts/automatic-switch-adapter'
import {
  automaticAccountSwitchOnwardMovedText,
  automaticAccountSwitchOnwardStoppedText,
  automaticAccountSwitchReasonText
} from '../../providers/accounts/automatic-switch-reason'
import type { JournalWriterPublication } from '../agent-session-journal/journal-writer-changes'
import type { StructuredAgentSessionHostSession } from './host/structured-agent-session-host-types'
import type { StructuredAgentSessionHost } from './host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from './host/structured-agent-session-provider-child'
import {
  ordinaryRetriesLeft,
  type HostUsageLimitCut
} from './recovery/structured-agent-session-usage-limit-chain'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAttachContext } from './acquisition/structured-agent-session-attach-context'
import { sameAccountHome } from './recovery/structured-agent-session-usage-limit-relaunch'

/** Writing the same id again revises the note in place. */
export async function writeStructuredAgentSessionOrcaNote(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  sessionId: string,
  clientMessageId: string,
  body: AgentJournalPlainStatusItem
): Promise<void> {
  const { journal } = await host.conversation(sessionId)
  await journal.appendItem({ provider: 'orca', clientMessageId }, body, {
    fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
}

export async function stageUsageLimitAccountMove(
  context: Pick<StructuredAgentSessionAttachContext, 'deps' | 'sessions' | 'now'>,
  sessionId: string,
  before: AgentSessionRecord['launchedAccount'],
  startedFor: string
): Promise<void> {
  const after = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (
    !before ||
    !after?.launchedAccount ||
    !session?.child ||
    session.child.fence !== after.launchedAccount.fence ||
    after.location.wslDistro !== null ||
    after.launchedAccount.fence === before.fence
  ) {
    return
  }
  const movedHome = Boolean(
    before.accountHome &&
    after.launchedAccount.accountHome &&
    !sameAccountHome(before.accountHome, after.launchedAccount.accountHome)
  )
  const movedId = Boolean(
    before.accountId !== undefined &&
    after.launchedAccount.accountId !== undefined &&
    before.accountId !== after.launchedAccount.accountId
  )
  if (!movedHome && !movedId) {
    return
  }
  try {
    const child = session.child
    const auto = context.deps.usageLimitAutoContinue
    const label =
      (after.launchedAccount.accountId
        ? auto?.accountLabel?.(after.provider, after.launchedAccount.accountId)?.label?.trim()
        : undefined) ||
      auto?.launchedAccountLabel?.(after)?.label?.trim() ||
      (!after.launchedAccount.accountId
        ? auto?.usableStartAccount?.(after, context.now())?.label?.trim()
        : undefined)
    if (!label) {
      return
    }
    const cut = await session.journal.reads.usageLimitCut({ excludeSubmission: startedFor })
    if (cut && !cut.signedOut) {
      child.pendingAccountMove = {
        submissions: new Set([startedFor]),
        turnItemId: cut.turnItemId,
        label
      }
    }
  } catch {
    // A missing notice must never block the send.
  }
}

/** Immediate, late and echoed acceptances all commit a provider receipt. */
export function publishAcceptedAccountMove(
  session: StructuredAgentSessionHostSession,
  publication: JournalWriterPublication
): void {
  const child = session.child
  const move = child?.pendingAccountMove
  if (!child || !move) {
    return
  }
  if (publication.resetPrompts) {
    delete child.pendingAccountMove
    return
  }
  for (const dispatch of publication.promptDispatches ?? []) {
    if (dispatch.state === 'rejected') {
      move.submissions.delete(dispatch.clientMessageId)
    }
  }
  if (!publication.receipts.some((receipt) => move.submissions.has(receipt.clientMessageId))) {
    return
  }
  delete child.pendingAccountMove
  void session.journal
    .appendItem(
      { provider: 'orca', clientMessageId: automaticSwitchNoteClientMessageId(move.turnItemId) },
      {
        kind: 'status',
        text: automaticSwitchMovedToSentence(move.label),
        tone: 'notice',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
      },
      { fence: child.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    .catch(() => {})
}

/** Writes one Orca switch notice per cut identity, revising in place only when text changes. */
export function createAutomaticSwitchNoteWriter(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  isOpen: (id: string) => boolean,
  onError: (error: unknown) => void
) {
  const checked = new WeakMap<AgentSessionJournal, string>()
  const noted = new Map<string, { id: string; text: string }>()
  const pendingReasons = new Map<
    string,
    { id: string; cut: HostUsageLimitCut; text: string; hop?: number }
  >()
  const noteKey = (id: string, cut: HostUsageLimitCut, hop?: number) =>
    hop !== undefined
      ? `${automaticSwitchCutIdentity(id, cut)}:${hop}`
      : automaticSwitchCutIdentity(id, cut)
  const write = async (
    id: string,
    cut: HostUsageLimitCut,
    text: string,
    hop?: number
  ): Promise<boolean> => {
    const key = noteKey(id, cut, hop)
    if (noted.get(key)?.text === text) {
      return true
    }
    const baseId = automaticSwitchNoteClientMessageId(cut.turnItemId)
    const clientMessageId = hop !== undefined ? `${baseId}:${hop}` : baseId
    try {
      await writeStructuredAgentSessionOrcaNote(host, id, clientMessageId, {
        kind: 'status',
        text,
        tone: 'notice',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
      })
      noted.set(key, { id, text })
      return true
    } catch (error) {
      onError(error)
      return false
    }
  }
  return {
    dismissWaiting: async (
      id: string,
      cut: HostUsageLimitCut,
      label: string,
      journal: AgentSessionJournal
    ) => {
      const key = noteKey(id, cut)
      if (checked.get(journal) === key) {
        return
      }
      const identity = {
        provider: 'orca' as const,
        clientMessageId: automaticSwitchNoteClientMessageId(cut.turnItemId)
      }
      try {
        const body = await journal.reads.itemBody(agentJournalItemKey(identity))
        if (
          body?.kind === 'status' &&
          body.text === automaticAccountSwitchReasonText('all-cooling-down', label)
        ) {
          await journal.appendTombstone(identity, {
            fence: structuredAgentSessionConversationFence(host.deps.store, id)
          })
          noted.delete(key)
        }
        checked.set(journal, key)
      } catch (error) {
        onError(error)
      }
    },
    flush: async (canWrite: () => boolean = () => true) => {
      for (const [key, entry] of noted) {
        if (!isOpen(entry.id)) {
          noted.delete(key)
        }
      }
      for (const [key, entry] of pendingReasons) {
        if (!isOpen(entry.id)) {
          pendingReasons.delete(key)
        } else if (canWrite() && (await write(entry.id, entry.cut, entry.text, entry.hop))) {
          pendingReasons.delete(key)
        }
      }
    },
    writeResult: async (
      result: AutomaticAccountSwitchResult,
      label: string,
      canWriteReason: (cut: AutomaticAccountSwitchCut) => boolean
    ): Promise<boolean> => {
      // A failed sign-in during a continuation has its own per-hop notice.
      if (!('reasons' in result) && result.movedFrom && result.movedTo) {
        const text = automaticAccountSwitchOnwardMovedText(result.movedFrom, result.movedTo)
        for (const { id, cut } of result.handled?.length ? result.handled : [result]) {
          if (isOpen(id)) {
            const key = noteKey(id, cut, result.hop)
            if (await write(id, cut, text, result.hop)) {
              pendingReasons.delete(key)
            } else {
              pendingReasons.set(key, { id, cut, text, hop: result.hop })
            }
          }
        }
      }
      const reasons = 'reasons' in result ? result.reasons : (result.skippedReasons ?? [])
      // A cut still waiting has no reason yet, so the sweep must not back off from it.
      let ok = !('reasons' in result && result.deferred?.length)
      for (const { cut, reason, onwardFrom, hop, profiles } of reasons) {
        if (reason === 'all-cooling-down' && !onwardFrom && !ordinaryRetriesLeft(cut.cut)) {
          continue
        }
        if (canWriteReason(cut)) {
          const text = onwardFrom
            ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
            : automaticAccountSwitchReasonText(reason, label, profiles)
          const wrote = await write(cut.id, cut.cut, text, hop)
          if (onwardFrom || reason === 'stays-on-profile') {
            const key = noteKey(cut.id, cut.cut, hop)
            if (wrote) {
              pendingReasons.delete(key)
            } else {
              pendingReasons.set(key, {
                id: cut.id,
                cut: cut.cut,
                text,
                ...(hop !== undefined ? { hop } : {})
              })
            }
          }
          ok = ok && wrote
        }
      }
      return ok
    }
  }
}

/** Removes a note written under `clientMessageId`. */
export async function removeStructuredAgentSessionOrcaNote(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  sessionId: string,
  clientMessageId: string
): Promise<void> {
  const { journal } = await host.conversation(sessionId)
  await journal.appendTombstone(
    { provider: 'orca', clientMessageId },
    { fence: structuredAgentSessionConversationFence(host.deps.store, sessionId) }
  )
}
