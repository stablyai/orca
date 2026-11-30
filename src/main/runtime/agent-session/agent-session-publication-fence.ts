const pending = new Map<Int32Array, ReadonlySet<string>>()
const runChatClosures = new Map<string, Int32Array>()
const runChatAttachmentAdmissions = new Map<string, number>()

const RUN_CHAT_CLOSE_PUBLICATION = ['run-chat-close']

export function holdRunChatClosePublication(
  sessionIds: readonly string[]
): ReturnType<typeof holdAgentSessionPublicationFence> | null {
  if (sessionIds.some((id) => runChatClosures.has(id) || runChatAttachmentAdmissions.has(id))) {
    return null
  }
  const held = holdAgentSessionPublicationFence(RUN_CHAT_CLOSE_PUBLICATION)
  for (const id of sessionIds) {
    runChatClosures.set(id, held.fence)
  }
  return {
    fence: held.fence,
    release: () => {
      for (const id of sessionIds) {
        if (runChatClosures.get(id) === held.fence) {
          runChatClosures.delete(id)
        }
      }
      held.release()
    }
  }
}

/** Source admission lasts through the async file claim and the final mailbox insert. */
export function holdRunChatAttachmentAdmission(sessionId: string): (() => void) | null {
  if (!admitRunChatCloseSource(sessionId)) {
    return null
  }
  runChatAttachmentAdmissions.set(sessionId, (runChatAttachmentAdmissions.get(sessionId) ?? 0) + 1)
  return () => {
    const count = runChatAttachmentAdmissions.get(sessionId) ?? 0
    if (count <= 1) {
      runChatAttachmentAdmissions.delete(sessionId)
    } else {
      runChatAttachmentAdmissions.set(sessionId, count - 1)
    }
  }
}

/** Claimed visibility is unresolved until the authoritative writer answers. */
export function runChatClosePublicationClaimed(sessionId: string): boolean {
  const fence = runChatClosures.get(sessionId)
  return fence !== undefined && Atomics.load(fence, 0) === 2
}

export function hasRunChatClosePublication(): boolean {
  return runChatClosures.size > 0
}

/** A source about to publish can revoke an unclaimed hide or must leave its effects unapplied. */
export function admitRunChatCloseSource(sessionId: string): boolean {
  const fence = runChatClosures.get(sessionId)
  return !fence || Atomics.compareExchange(fence, 0, 1, 0) !== 2
}

export function revokeRunChatClosePublications(): void {
  if (hasRunChatClosePublication()) {
    revokeAgentSessionPublicationFences(RUN_CHAT_CLOSE_PUBLICATION)
  }
}

/** Shared with the journal writer; revocation and publication contend on the same cell. */
export function holdAgentSessionPublicationFence(keys: readonly string[]): {
  fence: Int32Array
  release: () => void
} {
  const fence = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  Atomics.store(fence, 0, 1)
  pending.set(fence, new Set(keys))
  return {
    fence,
    release: () => {
      pending.delete(fence)
    }
  }
}

/** A concurrent authority change cancels pending opens, never an already committed opening. */
export function revokeAgentSessionPublicationFences(keys: readonly string[]): void {
  for (const [fence, held] of pending) {
    if (keys.some((key) => held.has(key))) {
      Atomics.compareExchange(fence, 0, 1, 0)
    }
  }
}

/** Called in the writing transaction immediately before publishing its visibility rows. */
export function commitAgentSessionPublicationFence(fence: Int32Array | undefined): void {
  if (fence && Atomics.compareExchange(fence, 0, 1, 2) !== 1) {
    throw new Error('bot_link_target_changed')
  }
}
