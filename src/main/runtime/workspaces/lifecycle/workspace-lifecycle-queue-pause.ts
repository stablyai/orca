import type { WorkspaceLifecycleKind } from '../../../../shared/sidebar-list/feed-facts/workspace-lifecycle-hints'
import type { LifecycleMembership } from './workspace-lifecycle-command'

const OBSERVE_RETRY_MS = 5_000

export type LifecyclePause = {
  kind: WorkspaceLifecycleKind
  observe: (() => Promise<void>) | null
}

export type PausableLifecycleQueue = {
  paused: LifecyclePause | null
  wake: (() => void) | null
  entries: unknown[]
  settling: number
  draining: boolean
}

/** Wait for owner observation before lifting the pause; silent owners retry later. */
export async function awaitLifecycleOwner(
  queue: PausableLifecycleQueue,
  paused: LifecyclePause,
  opts: {
    bump: () => void
    membership: LifecycleMembership
    retryDelay: (ms: number) => Promise<void>
  }
): Promise<void> {
  if (!paused.observe) {
    queue.paused = null
    opts.bump()
    return
  }
  const woken = new Promise<'woken'>((resolve) => (queue.wake = () => resolve('woken')))
  try {
    const answered = await Promise.race([
      paused.observe().then(
        () => true,
        () => false
      ),
      woken
    ])
    if (answered === true) {
      await new Promise<void>((done) => opts.membership(done))
      if (queue.paused === paused) {
        queue.paused = null
        opts.bump()
      }
    } else if (answered === false) {
      await Promise.race([opts.retryDelay(OBSERVE_RETRY_MS), woken])
    }
  } finally {
    queue.wake = null
  }
}

export function forgetIdleLifecycleQueue(
  queues: Map<string, PausableLifecycleQueue>,
  key: string,
  queue: PausableLifecycleQueue
): void {
  if (
    queue.entries.length === 0 &&
    !queue.paused &&
    queue.settling === 0 &&
    !queue.draining &&
    queues.get(key) === queue
  ) {
    queues.delete(key)
  }
}
