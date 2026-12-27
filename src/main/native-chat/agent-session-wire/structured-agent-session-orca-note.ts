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
import { usageLimitModelFamily } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import { automaticSwitchCutIdentity } from '../../providers/accounts/automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  AutomaticSwitchAdapter
} from '../../providers/accounts/automatic-switch-adapter'
import {
  automaticAccountSwitchOnwardMovedText,
  automaticAccountSwitchOnwardStoppedText,
  automaticAccountSwitchReasonText,
  translateAutomaticSwitchText,
  type AutomaticAccountSwitchSkipReason
} from '../../providers/accounts/automatic-switch-reason'
import type { StructuredAgentSessionHost } from './host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from './host/structured-agent-session-provider-child'
import { switchVerdictCutKey } from './recovery/structured-agent-session-switch-eligibility'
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

/** The reason a cut stays put, naming the model when it hit that model's own limit. */
function reasonText(
  reason: AutomaticAccountSwitchSkipReason,
  adapter: Pick<AutomaticSwitchAdapter, 'provider' | 'label'>,
  profiles: { from: string; to: string } | undefined,
  cut: AutomaticAccountSwitchCut
): string {
  if (reason !== 'all-cooling-down' || cut.cut.window !== 'weeklyModel') {
    return automaticAccountSwitchReasonText(reason, adapter, profiles)
  }
  const model = usageLimitModelFamily(cut.record?.options?.model)
  return model
    ? translateAutomaticSwitchText(
        'accounts.automaticSwitchReason.allCoolingDownModel',
        'All saved {{agent}} accounts are out of {{model}} usage. This chat will continue once one resets.',
        { agent: adapter.label, model }
      )
    : translateAutomaticSwitchText(
        'accounts.automaticSwitchReason.allCoolingDownUnnamedModel',
        "All saved {{agent}} accounts are out of this model's usage. This chat will continue once one resets.",
        { agent: adapter.label }
      )
}

function shouldExplainSkip({ cut, reason, onwardFrom }: AutomaticAccountSwitchSkip): boolean {
  return !(
    cut.cut.switchOnly ||
    cut.onward?.cause === 'prediction-denied' ||
    cut.onward?.cause === 'model-unavailable' ||
    (cut.onward && !onwardFrom && reason === 'no-other-account')
  )
}

/** Writes one Orca switch notice per cut identity, revising in place only when text changes. */
export function createAutomaticSwitchNoteWriter(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  isOpen: (id: string) => boolean,
  onError: (error: unknown) => void
) {
  const noted = new Map<string, { id: string; text: string }>()
  const pendingMoved = new Map<
    string,
    { id: string; cut: HostUsageLimitCut; text: string; hop?: number }
  >()
  const moves = new Map<string, { key: string; provider: string; send: () => Promise<boolean> }>()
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
    writeMoved: async (id: string, cut: Parameters<typeof switchVerdictCutKey>[1]) => {
      const move = moves.get(id)
      if (move?.key === switchVerdictCutKey(id, cut)) {
        moves.delete(id)
        await move.send()
      }
    },
    flush: async (canWrite: () => boolean = () => true) => {
      for (const id of moves.keys()) {
        if (!isOpen(id)) {
          moves.delete(id)
        }
      }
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
      adapter: Pick<AutomaticSwitchAdapter, 'provider' | 'label' | 'after'>,
      canWriteReason: (cut: AutomaticAccountSwitchCut) => boolean
    ): Promise<boolean> => {
      const { label } = adapter
      if (!('reasons' in result)) {
        const text =
          result.movedFrom &&
          result.movedTo &&
          (result.onwardCause ?? 'signed-out') === 'signed-out'
            ? automaticAccountSwitchOnwardMovedText(result.movedFrom, result.movedTo)
            : result.movedTo
              ? automaticSwitchMovedToSentence(result.movedTo)
              : `Switched this host to the next ${label} account automatically.`
        for (const [id, move] of moves) {
          if (move.provider === adapter.provider) {
            moves.delete(id)
          }
        }
        for (const cut of result.handled?.length ? result.handled : [result]) {
          if (isOpen(cut.id)) {
            const hop = result.handledHops
              ? result.handledHops.get(automaticSwitchCutIdentity(cut.id, cut.cut))
              : result.hop
            if (adapter.provider === 'claude' || adapter.provider === 'codex') {
              moves.set(cut.id, {
                key: switchVerdictCutKey(cut.id, cut.cut),
                provider: adapter.provider,
                send: async () =>
                  cut.cut.turnEndedAt > adapter.after() && write(cut.id, cut.cut, text, hop)
              })
              continue
            }
            const key = noteKey(cut.id, cut.cut, hop)
            if (await write(cut.id, cut.cut, text, hop)) {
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
        for (const skip of result.skippedReasons ?? []) {
          const { cut, reason, onwardFrom, hop, profiles } = skip
          if (canWriteReason(cut) && shouldExplainSkip(skip)) {
            const text = onwardFrom
              ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
              : reasonText(reason, adapter, profiles, cut)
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
      for (const skip of result.reasons) {
        const { cut, reason, onwardFrom, hop, profiles } = skip
        if (canWriteReason(cut) && shouldExplainSkip(skip)) {
          const text = onwardFrom
            ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
            : reasonText(reason, adapter, profiles, cut)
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
