import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BrowserWindow, WebContentsView, nativeTheme, type WebPreferences } from 'electron'
import {
  FRAME_EVENTS,
  type PluginFrameHello
} from '../../../shared/plugins/frames/plugin-frame-bridge'
import { PLUGIN_FRAME_IPC_CHANNEL } from '../../../shared/plugins/frames/plugin-frame-guest'
import {
  PLUGIN_PROTOCOL_VERSION,
  pluginEvent,
  pluginOutcomeResponse,
  readPluginEnvelope
} from '../../../shared/plugins/frames/plugin-protocol'
import {
  pluginFrameMethodsFor,
  pluginHostApiMinorFor
} from '../../../shared/plugins/workers/plugin-host-api'
import { PLUGIN_HOST_API_MAJOR } from '../../../shared/plugins/workers/plugin-host-api-major'
import { showWindowWithoutStealingFocus } from '../../window/activation/foreground-activation-policy'
import { hardenPluginFrameGuestPreferences } from '../../window/security/plugin-frame-guest-preferences'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'
import {
  admitPluginFrameAttach,
  attachPluginFrameGuest
} from '../panels/guest-isolation/plugin-frame-guest-registry'
import {
  bindPluginFrameGuests,
  preparePluginFrameGuest
} from '../panels/guest-isolation/plugin-frame-guest-sessions'
import { currentPluginFrameThemeSnapshot } from '../panels/guest-isolation/plugin-frame-theme-snapshot'
import type { PluginService } from '../plugin-service'

export type FloatingPanel = {
  instanceId: string
  present(): void
  close(): void
}

export async function prepareFloatingPanel(
  service: PluginService,
  key: string,
  id: string,
  current: () => boolean,
  signal: AbortSignal,
  locale: string,
  onClosed: (loadFailed: boolean) => void
): Promise<FloatingPanel> {
  const owner = `floating:${randomUUID()}`
  const unavailable = new Error('Floating plugin panel unavailable')
  bindPluginFrameGuests(service)
  const frame = await preparePluginFrameGuest(key, 'panel', id)
  if (!frame || !current() || !admitPluginFrameAttach(frame.partition, frame.url)) {
    throw unavailable
  }
  const prefs: WebPreferences = {}
  hardenPluginFrameGuestPreferences(
    prefs,
    join(resolveMainBundleDir(__dirname), 'plugin-frame-guest-preload.js'),
    frame.partition
  )
  prefs.additionalArguments?.push('--orca-floating-plugin')
  // The window receives desktop broadcasts. Only its sandboxed child view loads plugin code.
  const window = new BrowserWindow({
    show: false,
    width: 420,
    height: 480,
    minWidth: 320,
    minHeight: 240,
    title: `Orca · ${key}`,
    alwaysOnTop: true,
    fullscreenable: false,
    minimizable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  let loadFailed = false
  const close = (): void => {
    if (!window.isDestroyed()) {
      window.destroy()
    }
  }
  signal.addEventListener('abort', close, { once: true })
  window.once('closed', () => {
    signal.removeEventListener('abort', close)
    service.panels.revokeOwner(owner)
    onClosed(loadFailed)
  })
  try {
    const view = new WebContentsView({ webPreferences: prefs })
    const guest = view.webContents
    window.once('closed', () => {
      if (!guest.isDestroyed()) {
        guest.close({ waitForBeforeUnload: false })
      }
    })
    guest.once('destroyed', close)
    guest.once('render-process-gone', close)
    guest.on('will-navigate', (event) => event.preventDefault())
    guest.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        close()
      }
    })
    if (!attachPluginFrameGuest(guest, window.webContents) || guest.isDestroyed()) {
      throw unavailable
    }
    const alive = (): boolean => !window.isDestroyed() && !guest.isDestroyed()
    const opening = (): boolean => alive() && current()
    const entry = await service.panels.open(owner, key, id, opening, { shell: false })
    if (!entry || entry.ui === 'components' || !opening()) {
      throw unavailable
    }
    const { sessionToken } = entry
    const session = service.panels.sessionCaller(owner, sessionToken)
    if (!session || session.pluginKey !== key) {
      throw unavailable
    }
    window.contentView.addChildView(view)
    const resize = (): void => {
      const [width, height] = window.getContentSize()
      view.setBounds({ x: 0, y: 0, width, height })
    }
    resize()
    window.on('resize', resize)
    let presented = false
    const liveSession = (): boolean =>
      alive() && service.panels.sessionCaller(owner, sessionToken)?.caller.id === session.caller.id
    const connected = (): boolean => presented && liveSession() && guest.getURL() === frame.url
    const send = (data: unknown): void => {
      if (connected()) {
        guest.send(PLUGIN_FRAME_IPC_CHANNEL, data)
      }
    }
    const stop = await service.panelBridge.open(session.caller, key, (push) =>
      send(pluginEvent(FRAME_EVENTS.push, push))
    )
    if (!opening()) {
      stop()
      throw unavailable
    }
    window.once('closed', stop)
    guest.ipc.on(PLUGIN_FRAME_IPC_CHANNEL, (event, raw: unknown) => {
      if (!connected() || event.senderFrame !== guest.mainFrame) {
        return
      }
      const message = readPluginEnvelope(raw)
      if (message?.kind === 'evt' && message.event === FRAME_EVENTS.ready) {
        // This view has no full-trust renderer to vouch for frame gesture methods.
        const methods = pluginFrameMethodsFor('panel', false)
        const hello: PluginFrameHello = {
          protocol: PLUGIN_PROTOCOL_VERSION,
          surface: 'panel',
          locale,
          api: { major: PLUGIN_HOST_API_MAJOR, minor: pluginHostApiMinorFor(methods) },
          methods,
          theme: currentPluginFrameThemeSnapshot() ?? {
            colorScheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
            tokens: ''
          }
        }
        send(pluginEvent(FRAME_EVENTS.hello, hello))
      } else if (message?.kind === 'req') {
        void service.panels
          .execute(owner, { sessionToken, action: message.method, params: message.params })
          .then((outcome) => send(pluginOutcomeResponse(message.id, outcome)))
          .catch(close)
      }
    })
    return {
      instanceId: session.caller.id,
      present() {
        if (
          presented ||
          !opening() ||
          !liveSession() ||
          !admitPluginFrameAttach(frame.partition, frame.url)
        ) {
          throw unavailable
        }
        showWindowWithoutStealingFocus(window)
        if (!alive() || signal.aborted) {
          throw unavailable
        }
        signal.removeEventListener('abort', close)
        presented = true
        const failLoad = (): void => {
          loadFailed = liveSession()
          close()
        }
        guest.once('did-navigate', (_event, url, status) => {
          if (url !== frame.url || status >= 400) {
            failLoad()
          }
        })
        // Even without IPC, plugin HTML can write to the shared origin as soon as it loads.
        void guest.loadURL(frame.url).then(
          () => {
            if (!connected()) {
              close()
            }
          },
          (error: unknown) => {
            if (error instanceof Error && 'errno' in error && error.errno === -3) {
              close()
            } else {
              failLoad()
            }
          }
        )
      },
      close
    }
  } catch {
    close()
    throw unavailable
  }
}
