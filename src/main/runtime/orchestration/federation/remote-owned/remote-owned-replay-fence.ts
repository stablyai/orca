// worker-reimport rewinds a Run link's import position and asks its server to send the queue again.
// A pull that overlaps that window could import a later item first, moving the position past the
// replayed ones, or acknowledge them unread. A replay moves its server's fence when it starts and
// when it ends; a pull imports and acknowledges Run-link items only while no replay runs and the
// fence stands where it stood when that pull was sent. Anything it leaves is still pending there,
// and comes again in order. Replays of one server run one at a time, so a refused one never puts
// back a position another rewound, and each waits for the acknowledgments already sent there, so
// a late one never marks replayed items delivered again.
const fences = new Map<string, number>()
const replaying = new Set<string>()
const queues = new Map<string, Promise<unknown>>()
const acknowledgments = new Map<string, Set<Promise<unknown>>>()

export function remoteReplayFence(environmentId: string): number {
  return fences.get(environmentId) ?? 0
}

/** Runs a replay of one of `environmentId`'s Run queues behind the fence, after any earlier one. */
export function behindRemoteReplayFence<T>(
  environmentId: string,
  replay: () => Promise<T>
): Promise<T> {
  const turn = (queues.get(environmentId) ?? Promise.resolve()).then(() =>
    runReplay(environmentId, replay)
  )
  const settled = turn.then(
    () => undefined,
    () => undefined
  )
  queues.set(environmentId, settled)
  void settled.then(() => {
    if (queues.get(environmentId) === settled) {
      queues.delete(environmentId)
    }
  })
  return turn
}

async function runReplay<T>(environmentId: string, replay: () => Promise<T>): Promise<T> {
  fences.set(environmentId, remoteReplayFence(environmentId) + 1)
  replaying.add(environmentId)
  try {
    // Any acknowledgment sent from here on leaves Run-link items out, so these are the last.
    await Promise.allSettled(acknowledgments.get(environmentId) ?? new Set<Promise<unknown>>())
    return await replay()
  } finally {
    replaying.delete(environmentId)
    fences.set(environmentId, remoteReplayFence(environmentId) + 1)
  }
}

/** An acknowledgment on its way to `environmentId`; a replay starting meanwhile waits for it. */
export function trackRemoteAcknowledgment<T>(environmentId: string, sent: Promise<T>): Promise<T> {
  const pending = acknowledgments.get(environmentId) ?? new Set<Promise<unknown>>()
  acknowledgments.set(environmentId, pending)
  pending.add(sent)
  const forget = () => {
    pending.delete(sent)
    if (pending.size === 0 && acknowledgments.get(environmentId) === pending) {
      acknowledgments.delete(environmentId)
    }
  }
  sent.then(forget, forget)
  return sent
}

/** A Run-link item a pull left because a replay overlapped it. */
export const FENCED = Symbol('fenced')

/** What one pull saw of its server's fence, and the Run-link conversations it read. */
export type PullFence = {
  environmentId: string
  fence: number
  runLinks: Set<string>
}

export function openPullFence(environmentId: string): PullFence {
  return {
    environmentId,
    fence: remoteReplayFence(environmentId),
    runLinks: new Set()
  }
}

/** A replay runs now, or ran since the pull was sent. */
export function pullFenceMoved(pull: PullFence): boolean {
  return replaying.has(pull.environmentId) || remoteReplayFence(pull.environmentId) !== pull.fence
}

/** A replay since the pull was sent: acknowledging its Run-link items could ack replayed ones unread. */
export function dropFencedAcknowledgments(pull: PullFence, through: Map<string, number>): void {
  if (pullFenceMoved(pull)) {
    for (const conversationId of pull.runLinks) {
      through.delete(conversationId)
    }
  }
}
