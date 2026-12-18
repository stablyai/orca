import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkerDockPresence } from '../../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import { isOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { getOrCreateWorkerDockFeed } from './worker-dock-feed'

export function warmWorkerDockFeed(
  target: RuntimeClientTarget,
  sessionId: string,
  presence: WorkerDockPresence
): { release: () => void; answered: Promise<void> | null } {
  if (!isOrcaSessionId(sessionId)) {
    return { release: () => {}, answered: null }
  }
  const initialFeed = getWindowParkVisible()
    ? getOrCreateWorkerDockFeed(target, sessionId, presence)
    : undefined
  let settle: (() => void) | undefined
  const answered =
    initialFeed && !initialFeed.live ? new Promise<void>((resolve) => (settle = resolve)) : null
  const finish = (): void => {
    settle?.()
    settle = undefined
  }
  let unsubscribe: (() => void) | undefined
  let released = false
  const syncVisibility = (): void => {
    if (released) {
      return
    }
    if (getWindowParkVisible()) {
      unsubscribe ??= getOrCreateWorkerDockFeed(target, sessionId, presence)?.subscribe(
        finish,
        false
      )
    } else {
      finish()
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
  if (initialFeed) {
    unsubscribe = initialFeed.subscribe(finish, false)
  }
  const stopVisibility = subscribeWindowParkVisibility(syncVisibility)
  return {
    answered,
    release: () => {
      if (released) {
        return
      }
      released = true
      stopVisibility()
      finish()
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}
