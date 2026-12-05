// After a chat's turn, Orca checks the ```orca-ui cards it wrote and, when some can't be drawn, tells
// the agent once in a visible message listing the A2UI errors. It runs on the chat's own host, so no
// window needs to be open. A turn that answered such a note, or a connector's message, is never checked.

import { randomUUID } from 'node:crypto'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { StructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-host'
import { endedChatTurnRow } from '../../external-conversations/external-conversation-turn-opener'
import { orcaUiBlocksOf } from '../../../shared/native-chat/cards/orca-ui-fence'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { nativeChatScratchFolderFor } from '../conversation-files/native-chat-scratch-folder'
import { readNativeChatVisualFile } from '../conversation-files/native-chat-visual-file-read'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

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

/** The ended turn's opener and its replies, or null when no reply holds a card. The window can
 *  hold the turn before it too, so only rows after this turn's own opener count. */
function endedTurnCards(
  items: readonly AgentJournalRenderItem[],
  turnRow: AgentJournalRenderItem
): { opener: AgentJournalRenderItem | null; replies: string[] } | null {
  const openerId = readAgentJournalTurn(turnRow.body)?.userItemId
  const before = items.filter((item) => item.sequence <= turnRow.sequence)
  const opener =
    (openerId ? items.find((item) => item.itemId === openerId) : undefined) ??
    before.findLast((item) => messageText(item, 'user') !== null) ??
    null
  const replies = items
    .filter((item) => !opener || item.sequence > opener.sequence)
    .flatMap((item) => messageText(item, 'assistant') ?? [])
  return replies.some((text) => text.includes('orca-ui')) ? { opener, replies } : null
}

/** Whether the turn answered someone a note mustn't reach: a connector's message, or a repair note. */
function openerIsExcluded(
  opener: AgentJournalRenderItem | null,
  isRepairNote: (text: string) => boolean
): boolean {
  const body = opener?.body
  return (
    body?.kind === 'message' &&
    (body.origin === 'connector' || isRepairNote(messageText(opener!, 'user') ?? ''))
  )
}

/** Sends a note only into an idle chat whose newest turn is still the one it's about. */
async function sendNote(
  host: RepairHost,
  sessionId: string,
  /** The turn row's journal key, which the chat's latest turn names. */
  turnItemId: string,
  text: string
): Promise<void> {
  const record = host.deps.store.getConversation(sessionId)
  if (!record || host.publishedWork(sessionId)?.latestTurn?.itemId !== turnItemId) {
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
          work.publishedLatestTurn(null)?.itemId !== turnItemId
        ) {
          throw new Error('chat_moved_on')
        }
      }
    }
  )
}

/** The card files the turn names, read from the chat's scratch folder when this host holds it. */
async function readCardFiles(
  host: RepairHost,
  sessionId: string,
  replies: readonly string[]
): Promise<Map<string, string | null>> {
  const files = new Map<string, string | null>()
  const record = host.deps.store.getConversation(sessionId)
  if (
    !record ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro
  ) {
    return files
  }
  const folder = nativeChatScratchFolderFor(getProfileUserDataPath(), sessionId)
  for (const text of replies) {
    for (const block of orcaUiBlocksOf(text)) {
      if (block.kind === 'file' && !files.has(block.file)) {
        const read = await readNativeChatVisualFile(folder, block.file).catch(() => null)
        files.set(block.file, read?.ok && 'html' in read ? read.html : null)
      }
    }
  }
  return files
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
        // The newest turn by index alone: an optional read that never walks the chat's history.
        const { snapshot } = await (
          await host.journalReads(sessionId)
        ).operationWindow({ latestTurns: 1, turnShape: true, anchorsOnly: true, indexedOnly: true })
        const row = endedChatTurnRow(snapshot.items, turnId)
        const turn = row ? endedTurnCards(snapshot.items, row) : null
        if (!row || !turn) {
          return
        }
        // Card validation loads only once a turn has a card, never at host start.
        const { isOrcaUiRepairNote, orcaUiRepairNote, orcaUiTurnIssues } =
          await import('../../../shared/native-chat/cards/orca-ui-repair-note')
        if (openerIsExcluded(turn.opener, isOrcaUiRepairNote)) {
          return
        }
        const files = await readCardFiles(host, sessionId, turn.replies)
        // Updates naming a surface this turn didn't make are taken as aimed at earlier cards: reading
        // the whole chat on every turn end would cost too much, and the chat shows a card it can't find.
        const found = orcaUiTurnIssues(null, turn.replies, (file) => files.get(file) ?? null)
        if (found.length > 0) {
          await sendNote(host, sessionId, row.itemId, orcaUiRepairNote(found))
        }
      })().catch(() => undefined)
    }
  })
}
