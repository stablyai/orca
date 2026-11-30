import type { RpcResponse } from '../core'
import { isMobileE2EETextPayloadWithinLimit } from '../mobile/e2ee/mobile-e2ee-outbound-admission'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'

function formatMebibytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripOptionalItemOwnerFromBody(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) {
    return null
  }
  let nextFrom: Record<string, unknown> | null = null
  if (isRecord(body.from) && isRecord(body.from.orchestration)) {
    const orch = body.from.orchestration
    if (orch.message === 'mail-notice' && 'itemOwner' in orch) {
      const { itemOwner: _drop, ...restOrch } = orch
      nextFrom = { ...body.from, orchestration: restOrch }
    }
  }
  if (!('itemOwner' in body) && !nextFrom) {
    return null
  }
  const { itemOwner: _drop, ...restBody } = body
  return nextFrom ? { ...restBody, from: nextFrom } : restBody
}

function stripOptionalItemOwnerFromCard(card: unknown): Record<string, unknown> | null {
  if (!isRecord(card)) {
    return null
  }
  const nextBody = stripOptionalItemOwnerFromBody(card.body)
  if (!('itemOwner' in card) && !nextBody) {
    return null
  }
  const { itemOwner: _drop, ...restCard } = card
  return nextBody ? { ...restCard, body: nextBody } : restCard
}

function stripOptionalOwnerFromCards(cards: unknown): unknown[] | null {
  if (!Array.isArray(cards)) {
    return null
  }
  let next: unknown[] | null = null
  for (let i = 0; i < cards.length; i++) {
    const stripped = stripOptionalItemOwnerFromCard(cards[i])
    if (stripped) {
      if (!next) {
        next = cards.slice()
      }
      next[i] = stripped
    }
  }
  return next
}

function stripOptionalOwnerFromItems(items: unknown): unknown[] | null {
  if (!Array.isArray(items)) {
    return null
  }
  let next: unknown[] | null = null
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!isRecord(item) || !isRecord(item.body)) {
      continue
    }
    let nextBody: Record<string, unknown> | null = null
    if (item.body.kind === 'bot-item-note' && 'owner' in item.body) {
      const { owner: _drop, ...restBody } = item.body
      nextBody = restBody
    } else if (item.body.kind === 'message') {
      nextBody = stripOptionalItemOwnerFromBody(item.body)
    }
    if (nextBody) {
      if (!next) {
        next = items.slice()
      }
      next[i] = { ...item, body: nextBody }
    }
  }
  return next
}

function stripOptionalOwnerFromPage(page: unknown): Record<string, unknown> | null {
  if (!isRecord(page)) {
    return null
  }
  const nextCards = stripOptionalOwnerFromCards(page.queuedMessages)
  const nextItems = stripOptionalOwnerFromItems(page.items)
  if (!nextCards && !nextItems) {
    return null
  }
  return {
    ...page,
    ...(nextCards ? { queuedMessages: nextCards } : {}),
    ...(nextItems ? { items: nextItems } : {})
  }
}

/** Only runs when an oversize remote RPC reply (>4 MiB) could not be staged: drops display-only itemOwner/owner directly from the in-memory response without scanning or parsing the 4 MiB string. */
function trimOptionalItemOwnerFromResponseObject(response: RpcResponse): string | null {
  if (!response.ok || !isRecord(response.result)) {
    return null
  }
  const target = response.result
  const nextQueued = stripOptionalOwnerFromCards(target.queuedMessages)
  const nextPage = stripOptionalOwnerFromPage(target.page)
  const nextValuePage = isRecord(target.value)
    ? stripOptionalOwnerFromPage(target.value.page)
    : null
  const nextBatchItems = isRecord(target.batch)
    ? stripOptionalOwnerFromItems(target.batch.items)
    : null
  if (!nextQueued && !nextPage && !nextValuePage && !nextBatchItems) {
    return null
  }
  const nextResult: Record<string, unknown> = {
    ...target,
    ...(nextQueued ? { queuedMessages: nextQueued } : {}),
    ...(nextPage ? { page: nextPage } : {}),
    ...(nextValuePage && isRecord(target.value)
      ? { value: { ...target.value, page: nextValuePage } }
      : {}),
    ...(nextBatchItems && isRecord(target.batch)
      ? { batch: { ...target.batch, items: nextBatchItems } }
      : {})
  }
  return JSON.stringify({ ...response, result: nextResult })
}

const BOT_ITEM_OWNER_TRIM_METHODS = new Set([
  'agentSession.history',
  'agentSession.subscribe',
  'agentSession.ensure',
  'agentSession.create'
])

export function isBotItemOwnerTrimMethod(method: string): boolean {
  return BOT_ITEM_OWNER_TRIM_METHODS.has(method)
}

/** Return a per-request oversize error before encrypted-channel 1013 would close the socket and every sibling RPC. */
export function limitRuntimeRpcReplySize(
  requestId: string,
  reply: (response: string) => void,
  buildError: (id: string, code: string, message: string) => RpcResponse,
  /** Keeps an oversize reply for a client that reads it in parts; returns the reply naming it. */
  stageReply?: ((response: string, bytes: number) => RpcResponse | null) & {
    maxBytes?: () => number
  },
  /** Only agent-session chat methods can carry display-only bot-item owner metadata. */
  mayTrimBotItemOwners = false
): (response: string, responseObject?: RpcResponse) => void {
  return (response, responseObject) => {
    if (isMobileE2EETextPayloadWithinLimit(response)) {
      reply(response)
      return
    }
    const bytes = Buffer.byteLength(response, 'utf8')
    const staged = stageReply?.(response, bytes)
    if (staged) {
      reply(JSON.stringify(staged))
      return
    }
    const trimmed =
      mayTrimBotItemOwners && responseObject
        ? trimOptionalItemOwnerFromResponseObject(responseObject)
        : null
    if (trimmed && isMobileE2EETextPayloadWithinLimit(trimmed)) {
      reply(trimmed)
      return
    }
    const finalBytes = trimmed ? Buffer.byteLength(trimmed, 'utf8') : bytes
    if (trimmed && stageReply) {
      const stagedTrimmed = stageReply(trimmed, finalBytes)
      if (stagedTrimmed) {
        reply(JSON.stringify(stagedTrimmed))
        return
      }
    }
    reply(
      JSON.stringify(
        buildError(
          requestId,
          RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
          `The result (${formatMebibytes(finalBytes)}) is larger than the ${formatMebibytes(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)} a remote connection can carry in one reply.`
        )
      )
    )
  }
}
