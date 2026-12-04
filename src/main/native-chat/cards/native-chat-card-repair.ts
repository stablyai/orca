// After a chat's turn, Orca checks the ```orca-ui cards it wrote and, when some can't be drawn, tells
// the agent once in a visible message listing the A2UI errors. It runs on the chat's own host, so no
// window needs to be open. A turn that answered such a note, or a connector's message, is never checked.

import { randomUUID } from 'node:crypto'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  isOrcaUiRepairNote,
  orcaUiRepairNote,
  orcaUiTurnIssues
} from '../../../shared/native-chat/cards/orca-ui-repair-note'
import type { StructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-host'
import { readTurnEndedItems } from '../agent-session-wire/structured-agent-session-turn-context'

type RepairHost = Pick<
  StructuredAgentSessionHost,
  'subscribeTurnCompletions' | 'journalReads' | 'publishedWork' | 'currentWork' | 'send' | 'deps'
>

function messageText(item: AgentJournalRenderItem, role: 'user' | 'assistant'): string | null {
  const { body } = item
  if (body.kind !== 'message' || body.role !== role || !isRootAgentJournalItem(item)) {
    return null
  }
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** The note for a turn's broken cards, or null when there's nothing to say or it mustn't be said. */
export function nativeChatCardRepairNoteFor(
  items: readonly AgentJournalRenderItem[]
): string | null {
  const replies = items.flatMap((item) => messageText(item, 'assistant') ?? [])
  if (!replies.some((text) => text.includes('orca-ui'))) {
    return null
  }
  const opener = items.find((item) => messageText(item, 'user') !== null)
  const openerBody = opener?.body
  if (
    opener &&
    openerBody?.kind === 'message' &&
    (openerBody.origin === 'connector' || isOrcaUiRepairNote(messageText(opener, 'user') ?? ''))
  ) {
    return null
  }
  // Updates naming a surface this turn didn't make are taken as aimed at earlier cards: reading the
  // whole chat on every turn end would cost too much, and the chat itself shows a card it can't find.
  const found = orcaUiTurnIssues(null, replies)
  return found.length > 0 ? orcaUiRepairNote(found) : null
}

/** Sends a note only into an idle chat whose newest turn is still the one it's about. */
async function sendNote(
  host: RepairHost,
  sessionId: string,
  turnId: string,
  text: string
): Promise<void> {
  const record = host.deps.store.getConversation(sessionId)
  if (!record || host.publishedWork(sessionId)?.latestTurn?.itemId !== turnId) {
    return
  }
  await host.send(
    { callerKey: `trusted-local:card-repair:${sessionId}` },
    {
      ...structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: record.currentFence,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
      }),
      beforeRun: async () => {
        const work = await host.currentWork(sessionId)
        if (
          !work ||
          work.working() ||
          work.owesAnySend() ||
          work.hasActionablePrompt() ||
          work.publishedLatestTurn(null)?.itemId !== turnId
        ) {
          throw new Error('chat_moved_on')
        }
      }
    }
  )
}

export function installNativeChatCardRepair(host: RepairHost): () => void {
  const checked = new Set<string>()
  return host.subscribeTurnCompletions({
    id: 'host-card-repair',
    emit: (event) => {
      if (event.type !== 'completion' || event.completion.outcome !== 'success') {
        return
      }
      const { sessionId, turnId } = event.completion
      const key = `${sessionId}:${turnId}`
      if (checked.has(key)) {
        return
      }
      if (checked.size >= 1000) {
        checked.clear()
      }
      checked.add(key)
      void (async () => {
        const rows = await readTurnEndedItems(await host.journalReads(sessionId), turnId, null)
        const note = nativeChatCardRepairNoteFor(rows.items)
        if (note) {
          await sendNote(host, sessionId, turnId, note)
        }
      })().catch(() => undefined)
    }
  })
}
