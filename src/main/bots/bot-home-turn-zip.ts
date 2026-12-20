import { basename } from 'node:path'
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import {
  isChatZipAttachmentPath,
  nativeChatAttachmentPaths
} from '../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../shared/native-chat/input/composer/agent-image-paste'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/journal-turn-opener-rows'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import {
  readTurnEndedItems,
  type TurnEndedRows
} from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeRootOf } from './bot-home-chat-name'
import {
  findEligibleHomeZipReply,
  markBotHomeZipKey,
  recordBotHomeZipFailure,
  type ZipFailureReason,
  type ZipHost
} from './bot-home-turn-zip-notice'
import {
  readConfinedBotHomeZip,
  resolveBotHomeWorkspaceZipRelativePath,
  type BotHomeZipReadResult
} from './bot-home-turn-zip-read'
import { botOfSession } from './bot-session-tabs'

const RESTORED_TURN_WINDOW = 8
const inFlightByHost = new WeakMap<object, Map<string, Promise<void>>>()
const checkedByHost = new WeakMap<object, Set<string>>()
const restoredInFlightByHost = new WeakMap<object, Map<string, Promise<void>>>()
const restoredCheckedByHost = new WeakMap<object, Set<string>>()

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
  const found = findEligibleHomeZipReply(rows, turnId)
  if (!found) {
    return
  }
  const { reply, zip, blockIndex } = found
  if (!reply?.turnScope || reply.body.kind !== 'message' || !zip) {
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
    if (recorded) {
      markBotHomeZipKey(checkedByHost, host, checkedKey)
    }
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
    markBotHomeZipKey(checkedByHost, host, checkedKey)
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
      markBotHomeZipKey(checkedByHost, host, checkedKey)
    } else {
      await fail(zip.path)
    }
  }
}

/** Fail closed on reopened sessions: never reread unverified workspace ZIP paths from disk after restart; record one turn-scoped notice per interrupted turn. */
export function reportInterruptedBotHomeTurnZips(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  host: ZipHost,
  sessionId: string
): Promise<void> {
  let inFlight = restoredInFlightByHost.get(host)
  if (!inFlight) {
    inFlight = new Map()
    restoredInFlightByHost.set(host, inFlight)
  }
  const existing = inFlight.get(sessionId)
  if (existing) {
    return existing
  }
  const run = reportInterruptedBotHomeTurnZipsOnce(runtime, host, sessionId).finally(() => {
    inFlight.delete(sessionId)
  })
  inFlight.set(sessionId, run)
  return run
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
  const { snapshot } = await journal.reads.operationWindow({
    latestTurns: RESTORED_TURN_WINDOW,
    anchorsOnly: true,
    withoutToolOutput: true
  })
  const rows: TurnEndedRows = {
    ...(await readJournalTurnOpenerRows(journal.reads, snapshot.items)),
    head: snapshot.cursor.sequence
  }
  const turnIds = new Set<string>()
  for (const item of rows.items) {
    if (
      item.body.kind === 'turn' &&
      item.body.state === 'completed' &&
      item.body.outcome === 'success' &&
      isRootAgentJournalItem(item) &&
      journal.wroteBeforeOpen(item.sequence)
    ) {
      turnIds.add(item.body.turnId)
    }
  }
  let allSettled = true
  for (const turnId of turnIds) {
    const turnKey = `${sessionId}\0${turnId}`
    if (checkedByHost.get(host)?.has(turnKey) || inFlightByHost.get(host)?.has(turnKey)) {
      continue
    }
    const found = findEligibleHomeZipReply(rows, turnId)
    if (!found?.reply?.turnScope || !found.zip) {
      markBotHomeZipKey(checkedByHost, host, turnKey)
      continue
    }
    // Only flag unattached paths syntactically inside this bot's workspace without touching the ZIP on disk.
    const located = await resolveBotHomeWorkspaceZipRelativePath(runtime, bot, found.zip.path)
    if (!located) {
      markBotHomeZipKey(checkedByHost, host, turnKey)
      continue
    }
    const recorded = await recordBotHomeZipFailure(
      host,
      journal,
      epoch,
      sessionId,
      found.reply.itemId,
      found.reply.turnScope,
      found.zip.path,
      'interrupted',
      found.reply.sequence
    ).then(
      () => true,
      (error: unknown) => {
        console.warn('[bots] could not record interrupted Home Chat ZIP failure note', error)
        return false
      }
    )
    if (recorded) {
      markBotHomeZipKey(checkedByHost, host, turnKey)
    } else {
      allSettled = false
    }
  }
  if (allSettled) {
    markBotHomeZipKey(restoredCheckedByHost, host, sessionKey)
  }
}
