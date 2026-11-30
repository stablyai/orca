import type { RpcResponse } from '../core'
import { isMobileE2EETextPayloadWithinLimit } from '../mobile/e2ee/mobile-e2ee-outbound-admission'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'

function formatMebibytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function stripOptionalItemOwnerFromCard(card: unknown): boolean {
  if (!card || typeof card !== 'object') {
    return false
  }
  const record = card as Record<string, unknown>
  let changed = false
  if ('itemOwner' in record) {
    delete record.itemOwner
    changed = true
  }
  const body = record.body
  if (body && typeof body === 'object') {
    const bodyRec = body as Record<string, unknown>
    if ('itemOwner' in bodyRec) {
      delete bodyRec.itemOwner
      changed = true
    }
    const from = bodyRec.from
    if (from && typeof from === 'object') {
      const orch = (from as Record<string, unknown>).orchestration
      if (
        orch &&
        typeof orch === 'object' &&
        (orch as Record<string, unknown>).message === 'mail-notice' &&
        'itemOwner' in (orch as Record<string, unknown>)
      ) {
        delete (orch as Record<string, unknown>).itemOwner
        changed = true
      }
    }
  }
  return changed
}

function stripOptionalNoteOwnerFromItems(items: unknown): boolean {
  if (!Array.isArray(items)) {
    return false
  }
  let changed = false
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const body = (item as Record<string, unknown>).body
    if (
      body &&
      typeof body === 'object' &&
      (body as Record<string, unknown>).kind === 'bot-item-note' &&
      'owner' in (body as Record<string, unknown>)
    ) {
      delete (body as Record<string, unknown>).owner
      changed = true
    }
  }
  return changed
}

/** Only runs on already-oversize remote RPC replies (>4 MiB): drops display-only itemOwner/owner before staging or refusing. */
function trimOptionalItemOwnerFromOversizeReply(response: string): string | null {
  if (!response.includes('"itemOwner":{') && !response.includes('"owner":{')) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(response)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const root = parsed as Record<string, unknown>
  const targets = [root.result, root.data, root.params].filter(
    (entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object')
  )
  let changed = false
  for (const target of targets) {
    if (Array.isArray(target.queuedMessages)) {
      for (const card of target.queuedMessages) {
        changed = stripOptionalItemOwnerFromCard(card) || changed
      }
    }
    const page = target.page
    if (page && typeof page === 'object') {
      const pageRec = page as Record<string, unknown>
      if (Array.isArray(pageRec.queuedMessages)) {
        for (const card of pageRec.queuedMessages) {
          changed = stripOptionalItemOwnerFromCard(card) || changed
        }
      }
      changed = stripOptionalNoteOwnerFromItems(pageRec.items) || changed
    }
    const batch = target.batch
    if (batch && typeof batch === 'object') {
      changed = stripOptionalNoteOwnerFromItems((batch as Record<string, unknown>).items) || changed
    }
  }
  return changed ? JSON.stringify(parsed) : null
}

/** Return a per-request oversize error before encrypted-channel 1013 would close the socket and every sibling RPC. */
export function limitRuntimeRpcReplySize(
  requestId: string,
  reply: (response: string) => void,
  buildError: (id: string, code: string, message: string) => RpcResponse,
  /** Keeps an oversize reply for a client that reads it in parts; returns the reply naming it. */
  stageReply?: (response: string, bytes: number) => RpcResponse | null
): (response: string) => void {
  return (response) => {
    if (isMobileE2EETextPayloadWithinLimit(response)) {
      reply(response)
      return
    }
    const trimmed = trimOptionalItemOwnerFromOversizeReply(response)
    if (trimmed && isMobileE2EETextPayloadWithinLimit(trimmed)) {
      reply(trimmed)
      return
    }
    const candidate = trimmed ?? response
    const bytes = Buffer.byteLength(candidate, 'utf8')
    const staged = stageReply?.(candidate, bytes)
    if (staged) {
      reply(JSON.stringify(staged))
      return
    }
    reply(
      JSON.stringify(
        buildError(
          requestId,
          RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
          `The result (${formatMebibytes(bytes)}) is larger than the ${formatMebibytes(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)} a remote connection can carry in one reply.`
        )
      )
    )
  }
}
