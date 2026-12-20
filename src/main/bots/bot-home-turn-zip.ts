import { basename } from 'node:path'
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { formatNativeChatFileReference } from '../../shared/native-chat/input/composer/agent-image-paste'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeRootOf } from './bot-home-chat-name'
import {
  clearBotHomeZipNotices,
  clearBotHomeZipPendingSafely,
  findEligibleHomeZipReply,
  hasStoredChatZipAttachment,
  markBotHomeZipKey,
  parseZipPendingItemId,
  readBotHomeZipFailure,
  recordBotHomeZipFailure,
  recordBotHomeZipPending,
  type ZipFailureReason,
  type ZipHost
} from './bot-home-turn-zip-notice'
import { readConfinedBotHomeZip, type BotHomeZipReadResult } from './bot-home-turn-zip-read'
import { botOfSession } from './bot-session-tabs'

const inFlightByHost = new WeakMap<object, Map<string, Promise<void>>>()
const checkedByHost = new WeakMap<object, Set<string>>()
const restoredInFlightByHost = new WeakMap<object, Map<string, Promise<void>>>()
const restoredCheckedByHost = new WeakMap<object, Set<string>>()

function runOnceByKey(
  store: WeakMap<object, Map<string, Promise<void>>>,
  host: object,
  key: string,
  task: () => Promise<void>
): Promise<void> {
  let inFlight = store.get(host)
  if (!inFlight) {
    inFlight = new Map()
    store.set(host, inFlight)
  }
  const existing = inFlight.get(key)
  if (existing) {
    return existing
  }
  const run = task().finally(() => inFlight!.delete(key))
  inFlight.set(key, run)
  return run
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
  return runOnceByKey(inFlightByHost, host, key, () =>
    attachBotHomeTurnZipOnce(runtime, host, sessionId, turnId, key)
  )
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
  const found = findEligibleHomeZipReply(rows, turnId)
  if (!found) {
    return
  }
  const { reply, zip, blockIndex } = found
  if (!reply?.turnScope || reply.body.kind !== 'message' || !zip) {
    if (reply && hasStoredChatZipAttachment(reply)) {
      if (await clearBotHomeZipNotices(host, journal, sessionId, reply.itemId)) {
        markBotHomeZipKey(checkedByHost, host, checkedKey)
      }
      return
    }
    markBotHomeZipKey(checkedByHost, host, checkedKey)
    return
  }
  const identity = parseAgentJournalItemKey(reply.itemId)
  if (!identity) {
    markBotHomeZipKey(checkedByHost, host, checkedKey)
    return
  }
  const fail = async (zipPath: string, reason: ZipFailureReason = 'failed') => {
    const recorded = await recordBotHomeZipFailure(
      host,
      journal,
      epoch,
      sessionId,
      reply.itemId,
      reply.turnScope!,
      zipPath,
      reason,
      reply.sequence
    ).then(
      () => true,
      (error: unknown) => {
        console.warn('[bots] could not record Home Chat ZIP failure note', error)
        return false
      }
    )
    if (recorded && (await clearBotHomeZipPendingSafely(host, journal, sessionId, reply.itemId))) {
      markBotHomeZipKey(checkedByHost, host, checkedKey)
    }
  }
  const pendingRecorded = await recordBotHomeZipPending(
    host,
    journal,
    epoch,
    sessionId,
    reply.itemId,
    reply.turnScope,
    zip.path,
    reply.sequence
  ).catch((error: unknown) => {
    console.warn('[bots] could not record pending Home Chat ZIP note', error)
    return false
  })
  if (!pendingRecorded) {
    return
  }
  const read = await readConfinedBotHomeZip(runtime, bot, zip.path).catch(
    (): BotHomeZipReadResult => ({ ok: false, reason: 'failed' })
  )
  if (!read.ok) {
    await fail(zip.path, read.reason)
    return
  }
  const block = reply.body.blocks[blockIndex]
  if (block?.type !== 'text') {
    await clearBotHomeZipPendingSafely(host, journal, sessionId, reply.itemId)
    markBotHomeZipKey(checkedByHost, host, checkedKey)
    return
  }
  try {
    const stored = await store.storeFile(basename(zip.path), read.bytes)
    const reference = formatNativeChatFileReference(stored)
    const blocks = reply.body.blocks.slice()
    blocks[blockIndex] = {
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
    if (await clearBotHomeZipNotices(host, journal, sessionId, reply.itemId)) {
      markBotHomeZipKey(checkedByHost, host, checkedKey)
    }
  } catch {
    const latest = await journal.reads.item(reply.itemId).catch(() => null)
    if (hasStoredChatZipAttachment(latest)) {
      if (await clearBotHomeZipNotices(host, journal, sessionId, reply.itemId)) {
        markBotHomeZipKey(checkedByHost, host, checkedKey)
      }
    } else if (journal.cursor().epoch === epoch) {
      await fail(zip.path)
    }
  }
}

/** Retry only replies with recorded delivery intent on reopened sessions; leave historical references untouched. */
export function reportInterruptedBotHomeTurnZips(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  host: ZipHost,
  sessionId: string
): Promise<void> {
  return runOnceByKey(restoredInFlightByHost, host, sessionId, () =>
    reportInterruptedBotHomeTurnZipsOnce(runtime, host, sessionId)
  )
}

async function reportInterruptedBotHomeTurnZipsOnce(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  host: ZipHost,
  sessionId: string
): Promise<void> {
  const bot = botOfSession(runtime.bots, sessionId, host)
  if (!bot || botHomeOfSession(bot, sessionId, botHomeRootOf(host)) === null) {
    return
  }
  const { journal } = await host.conversation(sessionId)
  const { epoch } = journal.cursor()
  const sessionKey = `${sessionId}\0${epoch}`
  if (restoredCheckedByHost.get(host)?.has(sessionKey)) {
    return
  }
  const floor = await journal.reads.contextFloor()
  const pending: { pendingItemId: string; replyItemId: string; turnItemId?: string }[] = []
  await journal.reads.visitItems(
    { kinds: ['status'], outputs: 'preview' },
    (itemId, sequence, _body, attribution) => {
      const replyItemId =
        (floor === null || sequence > floor.sequence) && journal.wroteBeforeOpen(sequence)
          ? parseZipPendingItemId(itemId)
          : null
      if (replyItemId) {
        pending.push({
          pendingItemId: itemId,
          replyItemId,
          turnItemId:
            attribution.turnScope?.kind === 'turn' ? attribution.turnScope.turnItemId : undefined
        })
      }
    }
  )
  let allSettled = true
  const settlePending = async (
    entry: (typeof pending)[number],
    turnKey?: string,
    label?: string,
    clearNotices = false
  ) => {
    const ok = clearNotices
      ? await clearBotHomeZipNotices(
          host,
          journal,
          sessionId,
          entry.replyItemId,
          entry.pendingItemId
        )
      : await clearBotHomeZipPendingSafely(
          host,
          journal,
          sessionId,
          entry.replyItemId,
          entry.pendingItemId,
          label
        )
    if (!ok) {
      allSettled = false
    } else if (turnKey) {
      markBotHomeZipKey(checkedByHost, host, turnKey)
    }
  }
  for (const entry of pending) {
    const turnItem = entry.turnItemId ? await journal.reads.item(entry.turnItemId) : null
    if (
      !turnItem ||
      turnItem.body.kind !== 'turn' ||
      turnItem.body.state !== 'completed' ||
      turnItem.body.outcome !== 'success' ||
      !isRootAgentJournalItem(turnItem)
    ) {
      await settlePending(entry, undefined, 'orphaned pending Home Chat ZIP note')
      continue
    }
    if (!journal.wroteBeforeOpen(turnItem.sequence)) {
      continue
    }
    const turnId = turnItem.body.turnId
    const turnKey = `${sessionId}\0${turnId}`
    if (checkedByHost.get(host)?.has(turnKey) || inFlightByHost.get(host)?.has(turnKey)) {
      continue
    }
    const existingFailure = await readBotHomeZipFailure(journal, entry.replyItemId).catch(
      () => null
    )
    if (existingFailure) {
      await settlePending(entry, turnKey)
      continue
    }
    const reply = await journal.reads.item(entry.replyItemId).catch(() => null)
    if (hasStoredChatZipAttachment(reply)) {
      await settlePending(entry, turnKey, undefined, true)
      continue
    }
    await attachBotHomeTurnZip(runtime, host, sessionId, turnId).catch((error: unknown) => {
      allSettled = false
      console.warn('[bots] could not retry interrupted Home Chat ZIP', error)
    })
    if (!checkedByHost.get(host)?.has(turnKey)) {
      allSettled = false
    }
  }
  if (allSettled) {
    markBotHomeZipKey(restoredCheckedByHost, host, sessionKey)
  }
}
