import { setRuntimeBrowserUnavailableCause } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import { ORCAD_BROWSER_PARK_LABEL } from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { openServeBundlePark } from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import type { OrcadBrowserProvider } from '../orcad-browser-provider'
import {
  openWindowsBrowserInstallPark,
  watchOrcadBrowserInstallPark
} from '../orcad-browser-install-park'
import { ElectronServeBrowserProcess } from './electron-serve-browser-process'
import { electronSidecarIdentity } from './electron-sidecar-identity'

type CleanupFailedProvider = (
  processHandle: { pid?(): number | null; stop(): Promise<void> },
  startupError: unknown
) => Promise<never>

export async function startElectronServeBrowserProvider(
  executablePath: string,
  userDataPath: string,
  cleanupFailedProvider: CleanupFailedProvider,
  signal?: AbortSignal,
  environment?: NodeJS.ProcessEnv
): Promise<OrcadBrowserProvider> {
  const processHandle = new ElectronServeBrowserProcess(executablePath, userDataPath)
  // Register for macOS bundle replacement and Windows installer locks.
  const park =
    openWindowsBrowserInstallPark({ env: environment }) ??
    openServeBundlePark({
      executable: executablePath,
      label: ORCAD_BROWSER_PARK_LABEL,
      env: environment
    })
  // Launching the app while an installer replaces it fails or aborts the install; the watcher starts it once the hold ends.
  const parked = park ? await park.holds() : false
  signal?.throwIfAborted()
  if (!parked) {
    try {
      await processHandle.start(signal)
    } catch (error) {
      return cleanupFailedProvider(processHandle, error)
    }
  }
  const helper = {
    pid: () => processHandle.pid(),
    stop: () => processHandle.stop(),
    start: async (restartSignal: AbortSignal) => {
      try {
        await processHandle.start(restartSignal)
        setRuntimeBrowserUnavailableCause(null)
      } catch (error) {
        await processHandle.stop()
        throw error
      }
    }
  }
  const installPark = park ? watchOrcadBrowserInstallPark(helper, { park, parked }) : null
  return {
    kind: 'electron',
    supportsEngineCapability: (capability) => processHandle.sidecarWith(capability) !== null,
    getEngineDefaultProfileId: () => processHandle.getEngineDefaultProfileId(),
    listEngineSessionTabs: (worktreeId) => processHandle.sessionTabsForWorktree(worktreeId),
    createEngineSessionTabsReader: () => processHandle.createSessionTabsReader(),
    getWorktreeIdForTab: (browserPageId) => processHandle.getWorktreeIdForTab(browserPageId),
    identity: () => electronSidecarIdentity(processHandle),
    factory: (host) => processHandle.createCommands(host),
    isAvailable: () => processHandle.isAvailable(),
    stop: async () => {
      await installPark?.close()
      await processHandle.stop()
    }
  }
}
