import { basename, extname, isAbsolute } from 'node:path'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '../../shared/agent-session/journal/agent-session-turn-notice'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import {
  isChatAttachmentStorePath,
  isChatZipAttachmentPath,
  nativeChatAttachmentPaths,
  nativeChatAttachmentSpans
} from '../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../shared/native-chat/input/composer/agent-image-paste'
import {
  endedChatTurnOpener,
  endedChatTurnRow
} from '../external-conversations/external-conversation-turn-opener'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeRootOf } from './bot-home-chat-name'
import { readConfinedBotHomeZip, type BotHomeZipReadResult } from './bot-home-turn-zip-read'
import { botOfSession } from './bot-session-tabs'
import { isUntaggedUserMessage, realTurnCompleted } from './bot-turn-rows'

type ZipHost = Pick<StructuredAgentSessionHost, 'conversation' | 'deps'>
type ZipJournal = Awaited<ReturnType<ZipHost['conversation']>>['journal']
type ZipFailureReason = 'failed' | 'too-large'

const MAX_CHECKED_TURNS_PER_HOST = 500
const inFlightByHost = new WeakMap<object, Map<string, Promise<void>>>()
const checkedByHost = new WeakMap<object, Set<string>>()

function zipFailureNoteId(replyItemId: string): string {
  return `bot-home-zip-failed:${replyItemId}`
}

async function recordZipFailure(
  host: ZipHost,
  journal: ZipJournal,
  epoch: string,
  sessionId: string,
  replyItemId: string,
  zipPath: string,
  reason: ZipFailureReason = 'failed'
): Promise<void> {
  if (journal.cursor().epoch !== epoch) {
    return
  }
  const name = basename(zipPath)
  const text =
    reason === 'too-large'
      ? `Could not attach ${name} to this chat because it exceeds the 50 MB limit.`
      : `Could not attach ${name} to this chat.`
  const clientMessageId = zipFailureNoteId(replyItemId)
  const existing = await journal.reads.item(
    agentJournalItemKey({ provider: 'orca', clientMessageId })
  )
  // Re-check after awaiting reads so a concurrent /clear or rewind does not inherit a stale notice.
  if (journal.cursor().epoch !== epoch) {
    return
  }
  if (existing?.body.kind === 'status' && existing.body.text === text) {
    return
  }
  await journal.appendItem(
    { provider: 'orca', clientMessageId },
    {
      kind: 'status',
      text,
      tone: 'notice',
      presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION
    },
    {
      fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

async function clearZipFailure(
  host: ZipHost,
  journal: ZipJournal,
  epoch: string,
  sessionId: string,
  replyItemId: string
): Promise<void> {
  if (journal.cursor().epoch !== epoch) {
    return
  }
  const clientMessageId = zipFailureNoteId(replyItemId)
  const existing = await journal.reads.item(
    agentJournalItemKey({ provider: 'orca', clientMessageId })
  )
  if (!existing || journal.cursor().epoch !== epoch) {
    return
  }
  await journal.appendTombstone(
    { provider: 'orca', clientMessageId },
    { fence: structuredAgentSessionConversationFence(host.deps.store, sessionId) }
  )
}

function markTurnChecked(host: object, key: string): void {
  let checked = checkedByHost.get(host)
  if (!checked) {
    checked = new Set()
    checkedByHost.set(host, checked)
  }
  if (checked.size >= MAX_CHECKED_TURNS_PER_HOST) {
    checked.clear()
  }
  checked.add(key)
}

export function attachBotHomeTurnZip(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  host: ZipHost,
  sessionId: string,
  turnId: string
): Promise<void> {
  const key = `${sessionId}\0${turnId}`
  if (checkedByHost.get(host)?.has(key)) {
    return Promise.resolve()
  }
  let inFlight = inFlightByHost.get(host)
  if (!inFlight) {
    inFlight = new Map()
    inFlightByHost.set(host, inFlight)
  }
  const existing = inFlight.get(key)
  if (existing) {
    return existing
  }
  const run = attachBotHomeTurnZipOnce(runtime, host, sessionId, turnId, key).finally(() => {
    inFlight.delete(key)
  })
  inFlight.set(key, run)
  return run
}

async function attachBotHomeTurnZipOnce(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  host: ZipHost,
  sessionId: string,
  turnId: string,
  checkedKey: string
): Promise<void> {
  const store = getAgentSessionAttachmentStore()
  const bot = botOfSession(runtime.bots, sessionId, host)
  if (!store || !bot || botHomeOfSession(bot, sessionId, botHomeRootOf(host)) === null) {
    return
  }
  const { journal } = await host.conversation(sessionId)
  const { epoch } = journal.cursor()
  const rows = await readTurnEndedItems(journal.reads, turnId, null)
  const turn = endedChatTurnRow(rows.items, turnId)
  const opener = endedChatTurnOpener(rows, turnId)?.body
  if (
    !turn ||
    opener?.kind !== 'message' ||
    !isUntaggedUserMessage(opener) ||
    opener.connectorDelivery ||
    opener.connectorClaim ||
    !realTurnCompleted(rows, turnId)
  ) {
    return
  }
  const reply = rows.items.findLast(
    (item) =>
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turn.itemId &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'message' &&
      item.body.role === 'assistant'
  )
  if (!reply?.turnScope || reply.body.kind !== 'message') {
    markTurnChecked(host, checkedKey)
    return
  }
  const identity = parseAgentJournalItemKey(reply.itemId)
  if (!identity) {
    markTurnChecked(host, checkedKey)
    return
  }
  const fail = async (zipPath: string, reason: ZipFailureReason = 'failed') => {
    // Do not leak a failure notice into a newer context after /clear or rewind.
    if (journal.cursor().epoch !== epoch) {
      markTurnChecked(host, checkedKey)
      return
    }
    const recorded = await recordZipFailure(
      host,
      journal,
      epoch,
      sessionId,
      reply.itemId,
      zipPath,
      reason
    ).then(
      () => true,
      (error: unknown) => {
        console.warn('[bots] could not record Home Chat ZIP failure note', error)
        return false
      }
    )
    if (recorded) {
      markTurnChecked(host, checkedKey)
    }
  }
  for (const [index, block] of reply.body.blocks.entries()) {
    if (block.type !== 'text') {
      continue
    }
    const zip = nativeChatAttachmentSpans(
      block.text,
      (path) =>
        isAbsolute(path) &&
        extname(path).toLowerCase() === '.zip' &&
        !isChatAttachmentStorePath(path)
    ).find(
      ({ start, end }) =>
        !block.text.slice(block.text.lastIndexOf('\n', start - 1) + 1, start).trim() &&
        !block.text.slice(end).split('\n', 1)[0]?.trim()
    )
    if (!zip) {
      continue
    }
    const read = await readConfinedBotHomeZip(runtime, bot, zip.path).catch(
      (): BotHomeZipReadResult => ({ ok: false, reason: 'failed' })
    )
    if (!read.ok) {
      await fail(zip.path, read.reason)
      return
    }
    try {
      const stored = await store.storeFile(basename(zip.path), read.bytes)
      const reference = formatNativeChatFileReference(stored)
      const blocks = reply.body.blocks.slice()
      blocks[index] = {
        ...block,
        text: block.text.slice(0, zip.start) + reference + block.text.slice(zip.end)
      }
      await journal.appendClaimingAttachments(
        identity,
        { ...reply.body, blocks },
        {
          fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
          turnScope: reply.turnScope
        },
        {
          epoch,
          revision: reply.revision,
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: reference }] }
        }
      )
      const cleared = await clearZipFailure(host, journal, epoch, sessionId, reply.itemId).then(
        () => true,
        () => false
      )
      if (cleared) {
        markTurnChecked(host, checkedKey)
      }
    } catch {
      const latest = await journal.reads.item(reply.itemId).catch(() => null)
      const alreadyAttached =
        latest?.body.kind === 'message' &&
        latest.body.blocks.some(
          (entry) =>
            entry.type === 'text' &&
            nativeChatAttachmentPaths(entry.text).some(isChatZipAttachmentPath)
        )
      if (alreadyAttached) {
        const cleared = await clearZipFailure(host, journal, epoch, sessionId, reply.itemId).then(
          () => true,
          () => false
        )
        if (cleared) {
          markTurnChecked(host, checkedKey)
        }
      } else {
        await fail(zip.path)
      }
    }
    return
  }
  const hasStoredZip = reply.body.blocks.some(
    (entry) =>
      entry.type === 'text' && nativeChatAttachmentPaths(entry.text).some(isChatZipAttachmentPath)
  )
  if (hasStoredZip) {
    const cleared = await clearZipFailure(host, journal, epoch, sessionId, reply.itemId).then(
      () => true,
      () => false
    )
    if (!cleared) {
      return
    }
  }
  markTurnChecked(host, checkedKey)
}
