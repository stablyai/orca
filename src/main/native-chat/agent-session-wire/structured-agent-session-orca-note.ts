// A note Orca writes into a conversation: its clients show it, its agent is never sent it.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalPlainStatusItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../../shared/agent-session/journal/agent-session-turn-notice'
import { formatAgentTypeLabel } from '../../../shared/agent-status/presentation/agent-type-label'
import { automaticSwitchCutIdentity } from '../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider
} from '../../providers/accounts/automatic-switch-adapter'
import { automaticAccountSwitchReasonText } from '../../providers/accounts/automatic-switch-reason'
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

export type UnsupportedSwitchCut = {
  id: string
  provider: AutomaticSwitchProvider
  cut: HostUsageLimitCut & { turnEndedAt: number }
}

/** Writes one Orca switch notice per cut identity, revising in place only when text changes. */
export function createAutomaticSwitchNoteWriter(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  isOpen: (id: string) => boolean,
  onError: (error: unknown) => void
) {
  const noted = new Map<string, { id: string; text: string }>()
  const pendingMoved = new Map<string, { id: string; cut: HostUsageLimitCut; text: string }>()
  const write = async (id: string, cut: HostUsageLimitCut, text: string): Promise<boolean> => {
    const key = automaticSwitchCutIdentity(id, cut)
    if (noted.get(key)?.text === text) {
      return true
    }
    try {
      await writeStructuredAgentSessionOrcaNote(host, id, `automatic-switch:${cut.turnItemId}`, {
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
    flush: async (canWrite: () => boolean = () => true) => {
      for (const [key, entry] of noted) {
        if (!isOpen(entry.id)) {
          noted.delete(key)
        }
      }
      for (const [key, entry] of pendingMoved) {
        if (!isOpen(entry.id)) {
          pendingMoved.delete(key)
        } else if (canWrite() && (await write(entry.id, entry.cut, entry.text))) {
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
        const text = result.movedTo
          ? `Moved to ${result.movedTo}.`
          : `Switched this host to the next ${label} account automatically.`
        for (const cut of result.handled?.length ? result.handled : [result]) {
          if (isOpen(cut.id)) {
            const key = automaticSwitchCutIdentity(cut.id, cut.cut)
            if (await write(cut.id, cut.cut, text)) {
              pendingMoved.delete(key)
            } else {
              pendingMoved.set(key, { id: cut.id, cut: cut.cut, text })
            }
          }
        }
        for (const { cut, reason } of result.skippedReasons ?? []) {
          if (canWriteReason(cut)) {
            await write(cut.id, cut.cut, automaticAccountSwitchReasonText(reason, label))
          }
        }
        return true
      }
      let ok = true
      for (const { cut, reason } of result.reasons) {
        if (canWriteReason(cut)) {
          const wrote = await write(
            cut.id,
            cut.cut,
            automaticAccountSwitchReasonText(reason, label)
          )
          ok = ok && wrote
        }
      }
      return ok
    },
    writeUnsupported: async (
      entries: readonly UnsupportedSwitchCut[],
      canWrite: (entry: UnsupportedSwitchCut) => boolean
    ): Promise<void> => {
      for (const { id, provider, cut } of entries) {
        if (canWrite({ id, provider, cut })) {
          const text = automaticAccountSwitchReasonText(
            'no-saved-accounts',
            formatAgentTypeLabel(provider)
          )
          await write(id, cut, text)
        }
      }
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
