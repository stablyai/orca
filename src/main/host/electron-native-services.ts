import { installScreencastFitScaleReporting } from '../browser/cdp/screencast/browser-screencast-fit-scale'
import { setPairedRuntimeProxyResolver } from '../../shared/remote-runtime/requests/paired-runtime-websocket'
import { lookupPairedRuntimeRoute } from '../network/websocket-proxy-route'
import { ipcMain, powerMonitor, session } from 'electron'
import { setPtyHostBindings } from '../ipc/pty/pty-host-bindings'
import { windowOfSender } from '../window/app-window-registry'
import { electronRuntimeDesktopSurface } from './electron-runtime-desktop-surface'
import { setRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { installElectronBrowserCommands } from './electron-browser-commands'
import { electronHttpClient } from './electron-http-client'
import { setMainHttpClient } from '../network/http-client'
import { setSpeechServiceFactoriesLoader } from '../speech/speech-runtime-service'
import { setWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import { desktopWorktreeWatcherRemoval } from '../ipc/filesystem/watchers/filesystem-watcher'
import { setDefaultProxySessionResolver } from '../network/electron-default-proxy-session'
import {
  installElectronHeavyWorkerHost,
  installElectronJournalReaderHost
} from './electron-utility-worker-hosts'

export function installElectronNativeServices(): void {
  installScreencastFitScaleReporting()
  // Bind PTY IPC/power at process scope: headless serve has no window yet and must not register no-op handlers.
  setPtyHostBindings({
    ipc: ipcMain,
    power: powerMonitor,
    windowKeyOfSender: (sender) => windowOfSender(sender)?.windowKey ?? null,
    resolveFullTrustWindowOfSender: (sender) => {
      const entry = windowOfSender(sender)
      return entry?.trust === 'full' ? entry.window : null
    }
  })
  // Node hosts omit desktop surfaces and route notifications to paired clients instead.
  setRuntimeDesktopSurface(electronRuntimeDesktopSurface)
  // Install Chromium browser commands only in Electron; Node hosts advertise no browser capability and reject those RPCs.
  installElectronBrowserCommands()
  // A fixed override on the default session can hide a different scheme's system PAC rule.
  setDefaultProxySessionResolver((policy) =>
    policy === 'system' ? session.fromPartition('orca-system-proxy') : session.defaultSession
  )
  setPairedRuntimeProxyResolver((target, environmentId) =>
    lookupPairedRuntimeRoute(target, undefined, environmentId)
  )
  // Desktop integrations use Chromium networking; Node differs in proxy environment and user agent.
  setMainHttpClient(electronHttpClient)
  // Only Electron supplies streaming speech services; other hosts reject speech calls.
  setSpeechServiceFactoriesLoader(() =>
    import('./electron-speech-services').then((module) => module.electronSpeechServiceFactories)
  )
  setWorktreeWatcherRemoval(desktopWorktreeWatcherRemoval)
  installElectronJournalReaderHost()
  installElectronHeavyWorkerHost()
}
