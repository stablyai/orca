import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  splitConversationReferences,
  parseConversationReferenceUri,
  ConversationReferenceReadParams,
  type ConversationReferencePage,
  type ConversationReferenceRead
} from '#shared/conversation-reference'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readConversationReferenceJournal } from './conversation-reference-journal'
import { journalConversationMessages } from './conversation-reference-reader'

type Read = (request: ConversationReferenceRead) => Promise<ConversationReferencePage>
type Check = (id: string) => void | Promise<void>
type Target = { sessionId: string; messageId: string; epoch: string; reference: string }
const reading = new Map<string, number>()
const receipt = lazyZodSchema(() =>
  z.object({
    call: z.string().uuid(),
    state: z.enum(['read', 'failed', 'unavailable', 'retry']),
    version: z.string().optional(),
    versionThrough: z.number().int().positive().optional(),
    retry: ConversationReferenceReadParams.optional(),
    parts: z.array(
      z.object({
        id: z.string().uuid(),
        position: z.string(),
        message: z.number(),
        offset: z.number()
      })
    )
  })
)
type Receipt = z.infer<typeof receipt>

function directory() {
  return join(getAppEnvironment().getPath('userData'), 'conversation-references', 'reads')
}
function file(target: Target) {
  return join(
    directory(),
    `${createHash('sha256').update(JSON.stringify(target)).digest('hex')}.jsonl`
  )
}

async function receipts(path: string) {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  const events: Receipt[] = []
  for (const line of raw.split('\n')) {
    if (!line) {
      continue
    }
    try {
      events.push(receipt.parse(JSON.parse(line)))
    } catch {
      continue
    }
  }
  return events
}

async function record(path: string, entry: Receipt) {
  await mkdir(directory(), { recursive: true })
  await appendFile(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
}

async function targetOf(
  sessionId: string,
  reference: string,
  check: Check,
  activity?: ConversationReferenceRead['activity']
): Promise<Target | null> {
  await check(sessionId)
  const host = getStructuredAgentSessionHost()
  if (!host?.deps.store.getRecord(sessionId)) {
    return null
  }
  if (activity && !activity.retry && !activity.citation) {
    const tail = await host.history({ sessionId, direction: 'tail', limit: 1 })
    if (!tail.ok) {
      return null
    }
    return { sessionId, messageId: activity.messageId, epoch: tail.page.epoch, reference }
  }
  const snapshot = await readConversationReferenceJournal(host, sessionId)
  const messages = [...journalConversationMessages(snapshot)]
  const row = activity ? messages.findIndex((m) => m.id === activity.messageId) : messages.length
  if (row < 0) {
    return null
  }
  if (
    activity?.citation &&
    (messages[row]?.role !== 'assistant' ||
      !messages[row]?.text.includes(`](${reference}&cite=${activity.citation})`))
  ) {
    return null
  }
  const user =
    activity && !activity.citation
      ? messages[row]
      : messages.slice(0, row).findLast((m) => m.role === 'user')
  if (
    !user ||
    user.role !== 'user' ||
    !splitConversationReferences(user.text).some(
      (part) => typeof part !== 'string' && part.uri === reference
    )
  ) {
    return null
  }
  await check(sessionId)
  if (!host.deps.store.getRecord(sessionId)) {
    return null
  }
  return { sessionId, messageId: user.id, epoch: snapshot.cursor.epoch, reference }
}

function failed(error: unknown) {
  return error instanceof Error &&
    /unavailable|not available|changed|member|permission|no longer|missing|denied/i.test(
      error.message
    )
    ? ('unavailable' as const)
    : ('failed' as const)
}

async function showActivity(
  request: ConversationReferenceRead,
  activity: NonNullable<ConversationReferenceRead['activity']>,
  read: Read,
  check: Check
): Promise<ConversationReferencePage> {
  const { reference } = request
  const target = await targetOf(activity.sessionId, reference, check, activity)
  if (!target) {
    throw new Error('The message does not match this conversation reference.')
  }
  const path = file(target)
  const events = await receipts(path)
  const last = events.at(-1)
  const count = new Set(events.flatMap((e) => e.parts.map((p) => p.position))).size
  if (activity.citation) {
    for (const event of events) {
      const hit = event.parts.find((part) => part.id === activity.citation)
      if (!hit || !event.version) {
        continue
      }
      const page = await read({
        reference,
        version: event.version,
        ...(event.versionThrough ? { versionThrough: event.versionThrough } : {}),
        fromMessage: hit.message,
        textOffset: hit.offset,
        limit: 1
      })
      const m = page.messages[0]
      if (
        page.version !== event.version ||
        m?.position !== hit.position ||
        m.messageIndex !== hit.message ||
        m.textOffset !== hit.offset
      ) {
        throw new Error('The cited message changed.')
      }
      await check(activity.sessionId)
      return page
    }
    throw new Error('No matching source was read for this message.')
  }
  if (activity.retry && last?.retry) {
    const page = await read(last.retry)
    await record(path, { call: randomUUID(), state: 'retry', parts: [] })
    return page
  }
  const state = reading.has(path)
    ? 'reading'
    : last?.state === 'failed' || last?.state === 'unavailable'
      ? last.state
      : count
        ? 'read'
        : 'added'
  return {
    reference: { uri: reference, title: 'Conversation', agent: 'Orca' },
    messages: [],
    warnings: [],
    nextCursor: null,
    activity: { state, count }
  }
}

export async function readWithConversationActivity(
  request: ConversationReferenceRead,
  read: Read,
  check: Check,
  caller?: string
): Promise<ConversationReferencePage> {
  if (request.activity) {
    return showActivity(request, request.activity, read, check)
  }
  if (!caller) {
    return read(request)
  }
  const target = await targetOf(caller, request.reference, check)
  if (!target) {
    return read(request)
  }
  const path = file(target)
  const call = randomUUID()
  reading.set(path, (reading.get(path) ?? 0) + 1)
  try {
    const page = await read(request)
    await check(caller)
    if (!page.version || page.messages.some((m) => !m.position)) {
      return page
    }
    const sourceId = parseConversationReferenceUri(request.reference)?.id.slice(0, 8)
    const parts = page.messages
      .filter((m) => m.text.length > 0)
      .map((m) => {
        const id = randomUUID()
        m.citation = `[Source #${m.messageIndex + 1} · ${sourceId}](${request.reference}&cite=${id})`
        return { id, position: m.position!, message: m.messageIndex, offset: m.textOffset }
      })
    const versionThrough =
      page.follow === 'live' && page.selection?.kind === 'all' && page.last !== undefined
        ? page.last + 1
        : undefined
    await record(path, { call, state: 'read', version: page.version, versionThrough, parts })
    return page
  } catch (error) {
    await record(path, { call, state: failed(error), retry: request, parts: [] })
    throw error
  } finally {
    const remaining = (reading.get(path) ?? 1) - 1
    if (remaining) {
      reading.set(path, remaining)
    } else {
      reading.delete(path)
    }
  }
}
