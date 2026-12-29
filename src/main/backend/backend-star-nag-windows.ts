import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { StarNagWindows } from '../star-nag/service'
import type { RuntimeNotifierWindowsPort } from '../window/runtime-notifier/runtime-notifier-targets'
import type { createWindowDirectory } from './backend-window-relays'
export function createStarNagWindows(
  dir: ReturnType<typeof createWindowDirectory>,
  windowsPort: RuntimeNotifierWindowsPort
) {
  let startReminder: (() => void) | undefined
  let refreshRecorder: (() => void) | undefined
  const primary = () => {
    const entry = dir.byKey.get(MAIN_WINDOW_KEY)
    return entry && !entry.row.crashed ? entry : undefined
  }
  const recorder = () =>
    primary() ? undefined : dir.liveEntries().find((e) => e.row.kind !== 'main')
  const starNagWindows: StarNagWindows = {
    primaryId: () => primary()?.row.rendererId,
    show: (mode) => {
      const target = primary()
      return !!target && dir.sendToWindow(target.window, 'star-nag:show', { mode })
    },
    hide: () => windowsPort.sendToAllFull('star-nag:hide'),
    recorderId: () => recorder()?.row.rendererId,
    watchRecorder: (stop) => {
      let current = recorder()
      refreshRecorder = () => {
        const next = recorder()
        if (current !== next) {
          current?.notifications.send('star-nag:recorderChanged', false)
          current = next
          next?.notifications.send('star-nag:recorderChanged', true)
        }
        if (!next && ![...dir.byKey.values()].some((entry) => entry.row.kind !== 'main')) {
          stop()
        }
      }
      return () => {
        refreshRecorder = undefined
        current?.notifications.send('star-nag:recorderChanged', false)
      }
    }
  }

  return {
    windows: starNagWindows,
    afterFirstWindow(start: () => void) {
      startReminder = start
    },
    sync() {
      if (dir.byKey.size > 0 && startReminder) {
        startReminder()
        startReminder = undefined
      }
      refreshRecorder?.()
    }
  }
}
