// worker-reimport rewinds a Run link's import position and asks its server to send the queue again.
// A pull that overlaps that window could import a later item first, moving the position past the
// replayed ones, or acknowledge them unread. A replay moves its server's fence when it starts and
// when it ends; a pull imports and acknowledges Run-link items only while the fence stands where it
// stood when that pull was sent. Anything it leaves is still pending there, and comes again in order.
const fences = new Map<string, number>()

export function remoteReplayFence(environmentId: string): number {
  return fences.get(environmentId) ?? 0
}

/** Runs a replay of one of `environmentId`'s Run queues behind the fence. */
export async function behindRemoteReplayFence<T>(
  environmentId: string,
  replay: () => Promise<T>
): Promise<T> {
  fences.set(environmentId, remoteReplayFence(environmentId) + 1)
  try {
    return await replay()
  } finally {
    fences.set(environmentId, remoteReplayFence(environmentId) + 1)
  }
}

/** A Run-link item a pull left because a replay overlapped it. */
export const FENCED = Symbol('fenced')

/** What one pull saw of its server's fence, and the Run-link conversations it read. */
export type PullFence = { environmentId: string; fence: number; runLinks: Set<string> }

export function openPullFence(environmentId: string): PullFence {
  return { environmentId, fence: remoteReplayFence(environmentId), runLinks: new Set() }
}

export function pullFenceMoved(pull: PullFence): boolean {
  return remoteReplayFence(pull.environmentId) !== pull.fence
}

/** A replay since the pull was sent: acknowledging its Run-link items could ack replayed ones unread. */
export function dropFencedAcknowledgments(pull: PullFence, through: Map<string, number>): void {
  if (pullFenceMoved(pull)) {
    for (const conversationId of pull.runLinks) {
      through.delete(conversationId)
    }
  }
}
