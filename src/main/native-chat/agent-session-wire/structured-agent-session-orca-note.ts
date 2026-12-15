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
import type { StructuredAgentSessionHost } from './host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from './host/structured-agent-session-provider-child'
import type { HostUsageLimitCut } from './recovery/structured-agent-session-usage-limit-chain'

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

/** Writes one Orca switch notice per cut identity, revising in place only when text changes. */
export function createAutomaticSwitchNoteWriter(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  isOpen: (id: string) => boolean,
  onError: (error: unknown) => void
) {
  const checked = new WeakMap<AgentSessionJournal, string>()
  const noted = new Map<string, { id: string; text: string }>()
  const pendingMoved = new Map<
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
      for (const [key, entry] of pendingMoved) {
        if (!isOpen(entry.id)) {
          pendingMoved.delete(key)
        } else if (canWrite() && (await write(entry.id, entry.cut, entry.text, entry.hop))) {
          pendingMoved.delete(key)
        }
      }
    },
    writeResult: async (
      result: AutomaticAccountSwitchResult,
      label: string,
      canWriteReason: (cut: AutomaticAccountSwitchCut) => boolean
    ): Promise<boolean> => {
      if (!('reasons' in result)) {
        const text =
          result.movedFrom && result.movedTo
            ? automaticAccountSwitchOnwardMovedText(result.movedFrom, result.movedTo)
            : result.movedTo
              ? automaticSwitchMovedToSentence(result.movedTo)
              : `Switched this host to the next ${label} account automatically.`
        for (const cut of result.handled?.length ? result.handled : [result]) {
          if (isOpen(cut.id)) {
            const key = noteKey(cut.id, cut.cut, result.hop)
            if (await write(cut.id, cut.cut, text, result.hop)) {
              pendingMoved.delete(key)
            } else {
              pendingMoved.set(key, {
                id: cut.id,
                cut: cut.cut,
                text,
                ...(result.hop !== undefined ? { hop: result.hop } : {})
              })
            }
          }
        }
        for (const { cut, reason, onwardFrom, hop, profiles } of result.skippedReasons ?? []) {
          if (canWriteReason(cut)) {
            const text = onwardFrom
              ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
              : automaticAccountSwitchReasonText(reason, label, profiles)
            const wrote = await write(cut.id, cut.cut, text, hop)
            if (onwardFrom || reason === 'stays-on-profile') {
              const key = noteKey(cut.id, cut.cut, hop)
              if (wrote) {
                pendingMoved.delete(key)
              } else {
                pendingMoved.set(key, {
                  id: cut.id,
                  cut: cut.cut,
                  text,
                  ...(hop !== undefined ? { hop } : {})
                })
              }
            }
          }
        }
        return true
      }
      // A cut still waiting has no reason yet, so the sweep must not back off from it.
      let ok = !result.deferred?.length
      for (const { cut, reason, onwardFrom, hop, profiles } of result.reasons) {
        if (canWriteReason(cut)) {
          const text = onwardFrom
            ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
            : automaticAccountSwitchReasonText(reason, label, profiles)
          const wrote = await write(cut.id, cut.cut, text, hop)
          if (onwardFrom || reason === 'stays-on-profile') {
            const key = noteKey(cut.id, cut.cut, hop)
            if (wrote) {
              pendingMoved.delete(key)
            } else {
              pendingMoved.set(key, {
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
