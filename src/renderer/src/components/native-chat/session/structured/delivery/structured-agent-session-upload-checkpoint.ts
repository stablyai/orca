import { SendBodyStructure } from '../../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { handBackStructuredAgentSessionMessage } from './structured-agent-session-message-hand-back'
import {
  findStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import { nativeChatComposerDraftWriteSettled } from '../../../drafts/native-chat-composer-draft-persistence'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'

const PREFIX = 'orca:nativeChatUnissuedUpload:v1:'
const LIVE_PREFIX = 'orca:nativeChatUnissuedUploadLive:v1:'
const owned = new Map<string, string>()

type Checkpoint = Pick<
  StructuredAgentSessionPendingSend,
  'sessionId' | 'body' | 'imageConnectionIds'
>

/** A live copy is not eligible for recovery in another window. Reserve it before taking the draft. */
export function checkpointUnissuedStructuredUpload(
  entry: StructuredAgentSessionPendingSend
): boolean {
  const { clientMessageId: id, sessionId, body, imageConnectionIds } = entry
  if (!SendBodyStructure.safeParse(body).success) {
    return false
  }
  try {
    localStorage.setItem(LIVE_PREFIX + id, '1')
    localStorage.setItem(PREFIX + id, JSON.stringify({ sessionId, body, imageConnectionIds }))
    owned.set(id, sessionId)
    return true
  } catch {
    try {
      localStorage.removeItem(LIVE_PREFIX + id)
    } catch {
      // Storage can be disabled altogether.
    }
    return false
  }
}

export function discardUnissuedStructuredUpload(id: string): boolean {
  if (!owned.has(id)) {
    return true
  }
  try {
    // Remove the recoverable copy before losing the guard against recovery by another window.
    localStorage.removeItem(PREFIX + id)
    localStorage.removeItem(LIVE_PREFIX + id)
    owned.delete(id)
    return true
  } catch {
    return false
  }
}

/** Release only this window's copies; this removes a key, so a full quota cannot block recovery. */
export function releaseUnissuedStructuredUploadCheckpoints(): void {
  for (const [id, sessionId] of owned) {
    const entry = findStructuredAgentSessionPendingSend(sessionId, id)
    if (entry?.issued) {
      continue
    }
    try {
      localStorage.removeItem(LIVE_PREFIX + id)
      owned.delete(id)
    } catch {
      // Storage is unavailable; keep the backup rather than deleting its only copy.
    }
  }
}

export function hasUnissuedStructuredUploadCheckpoint(id: string): boolean {
  return owned.has(id)
}

export function discardUploadCheckpointAfterDraftWrite(
  entry: StructuredAgentSessionPendingSend
): void {
  if (!owned.has(entry.clientMessageId)) {
    return
  }
  const scopeKey = structuredAgentSessionDraftScopeKey(entry.sessionId)
  void nativeChatComposerDraftWriteSettled(scopeKey).then((durable) => {
    if (durable) {
      discardUnissuedStructuredUpload(entry.clientMessageId)
    }
  })
}

function parseCheckpoint(raw: string): Checkpoint | null {
  const value: unknown = JSON.parse(raw)
  if (
    typeof value !== 'object' ||
    value === null ||
    !('sessionId' in value) ||
    typeof value.sessionId !== 'string' ||
    !('body' in value)
  ) {
    return null
  }
  const body = SendBodyStructure.safeParse(value.body)
  if (!body.success) {
    return null
  }
  return {
    sessionId: value.sessionId,
    body: body.data,
    ...('imageConnectionIds' in value && Array.isArray(value.imageConnectionIds)
      ? {
          imageConnectionIds: value.imageConnectionIds.map((id) =>
            typeof id === 'string' ? id : null
          )
        }
      : {})
  }
}

/** Recover a draft, never a send. Keep the backup until the hand-back itself is durable. */
export async function recoverUnissuedStructuredUploadCheckpoints(): Promise<void> {
  let keys: string[]
  try {
    keys = Array.from(
      { length: localStorage.length },
      (_, index) => localStorage.key(index) ?? ''
    ).filter((key) => key.startsWith(PREFIX))
  } catch {
    return
  }
  for (const key of keys) {
    const id = key.slice(PREFIX.length)
    try {
      const raw = localStorage.getItem(key)
      if (raw === null || localStorage.getItem(LIVE_PREFIX + id) !== null) {
        continue
      }
      const saved = parseCheckpoint(raw)
      if (!saved) {
        continue
      }
      const { sessionId, body, imageConnectionIds } = saved
      if (
        handBackStructuredAgentSessionMessage(sessionId, id, body, imageConnectionIds) ||
        (await nativeChatComposerDraftWriteSettled(structuredAgentSessionDraftScopeKey(sessionId)))
      ) {
        localStorage.removeItem(key)
      }
    } catch (error) {
      console.warn('[native-chat-send] an upload draft could not be recovered', error)
    }
  }
}
