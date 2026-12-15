import type { BrowserWindow, IpcMainEvent, WebContents } from 'electron'
import { pluginDeclarativeHostUrl } from '../../../../shared/plugins/frames/plugin-frame-guest'
import {
  addFanoutListener,
  addFanoutListeners
} from '../../../runtime/events/event-listener-fanout'
import { isWindowShownAndVisible } from '../../../window/visibility/main-window-visibility'

export function trackDeclarativePanelVisibility(
  owner: BrowserWindow,
  guest: WebContents,
  frameKey: string
): void {
  const host = owner.webContents
  const runnerPrefix = pluginDeclarativeHostUrl(frameKey, '')
  let panelVisible = false
  let lifted = false
  let windowVisible = isWindowShownAndVisible(owner)
  const sync = (): void => {
    const active = panelVisible && windowVisible && isWindowShownAndVisible(owner)
    if (!guest.isDestroyed() && lifted !== active) {
      lifted = active
      guest.setBackgroundThrottling(!active)
    }
  }
  const stopPanel = addFanoutListener(
    host.ipc,
    'plugins:declarativePanelVisible',
    (event: IpcMainEvent, id: unknown, visible: unknown) => {
      if (guest.isDestroyed() || id !== guest.id || event.senderFrame !== host.mainFrame) {
        return
      }
      panelVisible = visible === true && guest.getURL().startsWith(runnerPrefix)
      sync()
    }
  )
  // Electron aggregates every guest into the owner compositor. Hide must win even before native flags settle.
  const stopHide = addFanoutListeners(owner, ['hide', 'minimize'], () => {
    windowVisible = false
    sync()
  })
  const stopShow = addFanoutListeners(owner, ['show', 'restore'], () => {
    windowVisible = true
    sync()
  })
  const reset = (): void => {
    panelVisible = false
    sync()
  }
  guest.on('did-navigate', (_event, url) => {
    if (!url.startsWith(runnerPrefix)) {
      reset()
    }
  })
  guest.on('render-process-gone', reset)
  guest.once('destroyed', () => {
    stopPanel()
    stopHide()
    stopShow()
  })
}
