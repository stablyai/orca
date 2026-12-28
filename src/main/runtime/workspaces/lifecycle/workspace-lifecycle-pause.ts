import type { WorkspaceLifecycleKind } from '#shared/sidebar-list/feed-facts/workspace-lifecycle-hints'
import type { LifecycleCommand, LifecycleMembership } from './workspace-lifecycle-command'

const OBSERVE_RETRY_MS = 5_000

export type Pause = {
  kind: WorkspaceLifecycleKind
  sleepScope?: string
  sleepVmId?: string
  observe: (() => Promise<void>) | null
}

export function recovers(pause: Pause | null, command: LifecycleCommand<unknown> | null): boolean {
  return (
    pause?.kind === 'sleep' &&
    pause.sleepScope !== undefined &&
    command?.kind === 'sleep' &&
    command.bypassPause === true &&
    command.sleepScope === pause.sleepScope
  )
}

/** A matching recovery or forced delete may interrupt either part of the wait.
 * Only the owner's answer followed by a fresh listing can release ordinary work. */
export async function ownerConfirmed(
  queue: { wake: (() => void) | null },
  paused: Pause,
  membership: LifecycleMembership,
  retryDelay: (ms: number) => Promise<void>
): Promise<boolean> {
  if (!paused.observe) {
    return true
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
      const fresh = new Promise<void>((done) => membership(done))
      return (await Promise.race([fresh, woken])) !== 'woken'
    }
    if (answered === false) {
      await Promise.race([retryDelay(OBSERVE_RETRY_MS), woken])
    }
    return false
  } finally {
    queue.wake = null
  }
}
