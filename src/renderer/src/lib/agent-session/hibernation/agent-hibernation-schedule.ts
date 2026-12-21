import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store/index'
import { isMainWindow } from '../../workspace/ownership/window-ownership-identity'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '../../window-activity/window-park-visibility'

export function scheduleAgentHibernationTicks(
  intervalMs: number,
  tick: () => void,
  onPause: () => void
): () => void {
  let interval: ReturnType<typeof setInterval> | undefined
  let unsubscribeStatuses: (() => void) | undefined
  const completed = new Set<string>()
  const setRunning = (running: boolean): void => {
    if (running) {
      interval ??= setInterval(tick, intervalMs)
    } else if (interval !== undefined) {
      clearInterval(interval)
      interval = undefined
      onPause()
    }
  }

  // A locked host can stay occluded for days. Wake the minute timer only for completed sessions.
  const update = (keys: ReadonlySet<string> | null): void => {
    const { agentStatusByPaneKey } = useAppStore.getState()
    if (!keys) {
      completed.clear()
    }
    for (const key of keys ?? agentStatusByPaneKey.keys()) {
      const entry = agentStatusByPaneKey.get(key)
      if (entry?.state === 'done' && entry.providerSession) {
        completed.add(key)
      } else {
        completed.delete(key)
      }
    }
    setRunning(completed.size > 0)
  }

  const reconcile = (visible: boolean): void => {
    unsubscribeStatuses?.()
    unsubscribeStatuses = undefined
    if (visible || !isMainWindow() || isPairedWebClientWindow()) {
      setRunning(visible)
      return
    }
    unsubscribeStatuses = useAppStore.getState().agentStatusByPaneKey.subscribeChanges(update)
    update(null)
  }

  reconcile(getWindowParkVisible())
  const unsubscribeVisibility = subscribeWindowParkVisibility(() => {
    const visible = getWindowParkVisible()
    reconcile(visible)
    if (visible) {
      tick()
    }
  })
  return () => {
    clearInterval(interval)
    unsubscribeStatuses?.()
    unsubscribeVisibility()
  }
}
