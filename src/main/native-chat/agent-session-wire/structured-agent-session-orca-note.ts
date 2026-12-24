// A note Orca writes into a conversation: its clients show it, its agent is never sent it.

import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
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
  AutomaticAccountSwitchResult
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
import type { HostUsageLimitCut } from './recovery/structured-agent-session-usage-limit-chain'

/** Writing the same id again revises the note in place. */
export async function writeStructuredAgentSessionOrcaNote(
  ...args: Parameters<typeof appendNote>
): Promise<void> {
  await appendNote(...args)
}

async function appendNote(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  sessionId: string,
  clientMessageId: string,
  body: AgentJournalPlainStatusItem
) {
  const { journal } = await host.conversation(sessionId)
  return journal.appendItem({ provider: 'orca', clientMessageId }, body, {
    fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE
  })
}

/** The reason a cut stays put, naming the model when it hit that model's own limit. */
function reasonText(
  reason: AutomaticAccountSwitchSkipReason,
  label: string,
  profiles: { from: string; to: string } | undefined,
  cut: AutomaticAccountSwitchCut
): string {
  if (reason !== 'all-cooling-down' || cut.cut.window !== 'weeklyModel') {
    return automaticAccountSwitchReasonText(reason, label, profiles)
  }
  const model = usageLimitModelFamily(cut.record?.options?.model)
  return model
    ? translateAutomaticSwitchText(
        'accounts.automaticSwitchReason.allCoolingDownModel',
        'All saved {{agent}} accounts are out of {{model}} usage. This chat will continue once one resets.',
        { agent: label, model }
      )
    : translateAutomaticSwitchText(
        'accounts.automaticSwitchReason.allCoolingDownUnnamedModel',
        "All saved {{agent}} accounts are out of this model's usage. This chat will continue once one resets.",
        { agent: label }
      )
}

/** Writes one Orca switch notice per cut identity, revising in place only when text changes. */
export function createAutomaticSwitchNoteWriter(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  isOpen: (id: string) => boolean,
  onError: (error: unknown) => void
) {
  type Note = { text?: string; refusal?: boolean }
  const noted = new Map<string, { turn: string; notes: Map<number | undefined, Note> }>()
  const current = (id: string, turn: string) => {
    const note = noted.get(id)
    return note?.turn === turn ? note.notes : undefined
  }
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
    hop?: number,
    refusal = false
  ): Promise<boolean> => {
    const turn = cut.turnItemId
    const notes = current(id, turn) ?? new Map<number | undefined, Note>()
    const prior = notes.get(hop)
    if (prior?.text === text || ((refusal || !text) && prior && !prior.refusal)) {
      return true
    }
    const baseId = automaticSwitchNoteClientMessageId(turn)
    const clientMessageId = hop !== undefined ? `${baseId}:${hop}` : baseId
    try {
      if (!text) {
        if (!prior) {
          const { journal } = await host.conversation(id)
          const body = (
            await journal.reads.item(agentJournalItemKey({ provider: 'orca', clientMessageId }))
          )?.body
          if (body?.kind !== 'status' || !body.switchRefusal) {
            return true
          }
        }
        await removeStructuredAgentSessionOrcaNote(host, id, clientMessageId)
        notes.delete(hop)
        if (!notes.size) {
          noted.delete(id)
        }
        return true
      }
      const written = await appendNote(host, id, clientMessageId, {
        kind: 'status',
        text,
        tone: 'notice',
        presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION,
        ...(refusal && { switchRefusal: true })
      })
      notes.set(hop, written ? { text, refusal } : {})
      noted.set(id, { turn, notes })
      return true
    } catch (error) {
      onError(error)
      return false
    }
  }
  return {
    releaseExcept: (id: string, turn?: string) => {
      if (noted.get(id)?.turn !== turn) {
        noted.delete(id)
      }
    },
    refusalText: (id: string, turn: string) => {
      const note = current(id, turn)?.get(undefined)
      return note?.refusal ? note.text : undefined
    },
    deliverRefusals: async (
      cuts: readonly AutomaticAccountSwitchCut[],
      missing: Map<string, string>,
      canWrite: (c: AutomaticAccountSwitchCut) => boolean
    ) => {
      if (!missing.size) {
        return
      }
      for (const c of cuts) {
        const text = missing.get(c.id)
        if (text && canWrite(c) && (await write(c.id, c.cut, text, undefined, true))) {
          missing.delete(c.id)
        }
      }
    },
    /** Takes back the refusals of chats that moved after all without a note of their own. */
    retractRefusals: async (moved: readonly AutomaticAccountSwitchCut[]) => {
      for (const { id, cut } of moved) {
        const key = noteKey(id, cut)
        if (!pendingMoved.has(key) && !(await write(id, cut, ''))) {
          pendingMoved.set(key, { id, cut, text: '' })
        }
      }
    },
    flush: async (canWrite: () => boolean = () => true) => {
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
          result.movedFrom &&
          result.movedTo &&
          (result.onwardCause ?? 'signed-out') === 'signed-out'
            ? automaticAccountSwitchOnwardMovedText(result.movedFrom, result.movedTo)
            : result.movedTo
              ? automaticSwitchMovedToSentence(result.movedTo)
              : `Switched this host to the next ${label} account automatically.`
        for (const cut of result.handled?.length ? result.handled : [result]) {
          if (isOpen(cut.id)) {
            const hop = result.handledHops
              ? result.handledHops.get(automaticSwitchCutIdentity(cut.id, cut.cut))
              : result.hop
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
        for (const { cut, reason, onwardFrom, hop, profiles } of result.skippedReasons ?? []) {
          if (
            canWriteReason(cut) &&
            !(
              cut.cut.switchOnly ||
              cut.onward?.cause === 'prediction-denied' ||
              (cut.onward && !onwardFrom && reason === 'no-other-account')
            )
          ) {
            const text = onwardFrom
              ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
              : reasonText(reason, label, profiles, cut)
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
        if (
          canWriteReason(cut) &&
          !(
            cut.cut.switchOnly ||
            cut.onward?.cause === 'prediction-denied' ||
            (cut.onward && !onwardFrom && reason === 'no-other-account')
          )
        ) {
          const text = onwardFrom
            ? automaticAccountSwitchOnwardStoppedText(onwardFrom, label)
            : reasonText(reason, label, profiles, cut)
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
