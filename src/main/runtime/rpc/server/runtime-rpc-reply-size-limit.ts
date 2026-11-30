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

function stripOptionalItemOwnerFromBody(body: unknown): boolean {
  if (!isRecord(body)) {
    return false
  }
  let changed = false
  if ('itemOwner' in body) {
    delete body.itemOwner
    changed = true
  }
  if (isRecord(body.from) && isRecord(body.from.orchestration)) {
    const orch = body.from.orchestration
    if (orch.message === 'mail-notice' && 'itemOwner' in orch) {
      delete orch.itemOwner
      changed = true
    }
  }
  return changed
}

function stripOptionalItemOwnerFromCard(card: unknown): boolean {
  if (!isRecord(card)) {
    return false
  }
  let changed = false
  if ('itemOwner' in card) {
    delete card.itemOwner
    changed = true
  }
  return stripOptionalItemOwnerFromBody(card.body) || changed
}

function stripOptionalOwnerFromItems(items: unknown): boolean {
  if (!Array.isArray(items)) {
    return false
  }
  let changed = false
  for (const item of items) {
    if (!isRecord(item) || !isRecord(item.body)) {
      continue
    }
    if (item.body.kind === 'bot-item-note' && 'owner' in item.body) {
      delete item.body.owner
      changed = true
    } else if (item.body.kind === 'message') {
      changed = stripOptionalItemOwnerFromBody(item.body) || changed
    }
  }
  return changed
}

/** Measure exact UTF-8 bytes of flat `marker...}` JSON objects (plus leading comma) up to `targetBytes`. */
function measureMarkerObjectBytes(text: string, marker: string, targetBytes: number): number {
  let saved = 0
  let pos = 0
  while (saved < targetBytes) {
    const start = text.indexOf(marker, pos)
    if (start === -1) {
      break
    }
    let i = start + marker.length
    let inString = false
    let depth = 1
    while (i < text.length && depth > 0) {
      const ch = text.charCodeAt(i)
      if (inString) {
        if (ch === 92) {
          i += 2
          continue
        }
        if (ch === 34) {
          inString = false
        }
      } else if (ch === 34) {
        inString = true
      } else if (ch === 123) {
        depth++
      } else if (ch === 125) {
        depth--
      }
      i++
    }
    if (depth === 0) {
      saved += Buffer.byteLength(text.slice(start, i), 'utf8') + 1
    }
    pos = i
  }
  return saved
}

/** Only runs when an oversize remote RPC reply (>4 MiB) could not be staged: drops display-only itemOwner/owner before retrying or refusing. */
function trimOptionalItemOwnerFromOversizeReply(
  response: string,
  minBytesToSave: number
): string | null {
  const hasItemOwner = response.includes('"itemOwner":{')
  const hasNoteOwner = response.includes('"kind":"bot-item-note"') && response.includes('"owner":{')
  if (!hasItemOwner && !hasNoteOwner) {
    return null
  }
  if (minBytesToSave > 0) {
    const itemBytes = hasItemOwner
      ? measureMarkerObjectBytes(response, '"itemOwner":{', minBytesToSave)
      : 0
    const remaining = minBytesToSave - itemBytes
    const noteBytes =
      remaining > 0 && hasNoteOwner ? measureMarkerObjectBytes(response, '"owner":{', remaining) : 0
    if (itemBytes + noteBytes < minBytesToSave) {
      return null
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(response)
  } catch {
    return null
  }
  if (!isRecord(parsed) || !isRecord(parsed.result)) {
    return null
  }
  const target = parsed.result
  let changed = false
  if (Array.isArray(target.queuedMessages)) {
    for (const card of target.queuedMessages) {
      changed = stripOptionalItemOwnerFromCard(card) || changed
    }
  }
  if (isRecord(target.page)) {
    if (Array.isArray(target.page.queuedMessages)) {
      for (const card of target.page.queuedMessages) {
        changed = stripOptionalItemOwnerFromCard(card) || changed
      }
    }
    changed = stripOptionalOwnerFromItems(target.page.items) || changed
  }
  if (isRecord(target.value) && isRecord(target.value.page)) {
    if (Array.isArray(target.value.page.queuedMessages)) {
      for (const card of target.value.page.queuedMessages) {
        changed = stripOptionalItemOwnerFromCard(card) || changed
      }
    }
    changed = stripOptionalOwnerFromItems(target.value.page.items) || changed
  }
  if (isRecord(target.batch)) {
    changed = stripOptionalOwnerFromItems(target.batch.items) || changed
  }
  return changed ? JSON.stringify(parsed) : null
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
): (response: string) => void {
  return (response) => {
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
    const targetLimit = Math.max(
      REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES,
      stageReply?.maxBytes?.() ?? 0
    )
    const trimmed = mayTrimBotItemOwners
      ? trimOptionalItemOwnerFromOversizeReply(response, Math.max(0, bytes - targetLimit))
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
