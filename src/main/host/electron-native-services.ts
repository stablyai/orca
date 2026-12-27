import { installScreencastFitScaleReporting } from '../browser/cdp/screencast/browser-screencast-fit-scale'
import { ipcMain, powerMonitor, session } from 'electron'
import { setPtyHostBindings } from '../runtime/terminal/pty/pty-host-bindings'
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
import { setApiKeyAgentDepsLoader } from '../api-keys/api-key-agent-host'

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
  // Electron consults default-session proxy config; Node hosts use environment only.
  setDefaultProxySessionResolver(() => session.defaultSession)
  // Desktop integrations use Chromium networking; Node differs in proxy environment and user agent.
  setMainHttpClient(electronHttpClient)
  // Only Electron supplies streaming speech services; other hosts reject speech calls.
  setSpeechServiceFactoriesLoader(() =>
    import('./electron-speech-services').then((module) => module.electronSpeechServiceFactories)
  )
  setWorktreeWatcherRemoval(desktopWorktreeWatcherRemoval)
  // Only Electron can unseal the API key vault; other hosts refuse key calls.
  setApiKeyAgentDepsLoader(() =>
    import('../api-keys/api-key-agent-deps').then((module) => module.liveApiKeyAgentDeps())
  )
  installElectronJournalReaderHost()
  installElectronHeavyWorkerHost()
}
