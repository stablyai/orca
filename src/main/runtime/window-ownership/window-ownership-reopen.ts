import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export async function runFocusWindowOrReopenMain(
  ports: WindowOwnershipPorts,
  windowKey: string
): Promise<boolean> {
  if (ports.windows.isLive(windowKey) && ports.windows.focusWindow(windowKey, 'focus')) {
    return true
  }
  if (windowKey === MAIN_WINDOW_KEY && ports.windows.openMainWindow) {
    const opened = await Promise.resolve(ports.windows.openMainWindow())
    if (opened) {
      ports.windows.focusWindow(MAIN_WINDOW_KEY, 'focus')
      return true
    }
  }
  return false
}
