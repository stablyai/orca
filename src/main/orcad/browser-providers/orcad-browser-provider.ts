import { access, mkdir, open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { RuntimeMobileSessionBrowserTab } from '../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  setRuntimeBrowserUnavailableCause,
  type RuntimeBrowserCommandsFactory,
  type RuntimeBrowserIdentity,
  type RuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { ExternalChromiumBrowserProcess } from './chromium/external-chromium-browser-process'
import { parseChromiumCdpEndpoint } from './chromium/external-chromium-agent-browser-environment'
import type { ExternalChromiumLaunch } from './chromium/external-chromium-browser-session'
import { resolveOrcadAgentBrowserBinary } from './orcad-agent-browser-binary'
import { ElectronServeBrowserProcess } from './electron/electron-serve-browser-process'
import { electronSidecarIdentity } from './electron/electron-sidecar-identity'
import {
  openWindowsBrowserInstallPark,
  watchOrcadBrowserInstallPark
} from './orcad-browser-install-park'
import { openServeBundlePark } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-park'
import { ORCAD_BROWSER_PARK_LABEL } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { errorMessage } from '../../../shared/errors/error-message'
import { ORCA_SERVE_APPIMAGE_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

export type OrcadBrowserProvider = {
  kind: 'electron' | 'chromium'
  factory: RuntimeBrowserCommandsFactory
  isAvailable(): boolean
  /** Engine-served capabilities, such as the cookie clears, that an older browser engine lacks. */
  supportsEngineCapability?(capability: string): boolean
  /** Configured non-default profile on the engine for new tabs, or null for Default. */
  getEngineDefaultProfileId?(): Promise<string | null>
  /** Streamable engine pages in a workspace, published to clients' session tabs. */
  listEngineSessionTabs?(worktreeId: string): readonly RuntimeMobileSessionBrowserTab[]
  /** Single-probe reader for synchronous multi-workspace inventory passes. */
  createEngineSessionTabsReader?(): (
    worktreeId: string
  ) => readonly RuntimeMobileSessionBrowserTab[]
  identity?(): RuntimeBrowserIdentity | null
  stop(): Promise<void>
}

export type OrcadBrowserProviderOptions = {
  userDataPath: string
  signal?: AbortSignal
  environment?: NodeJS.ProcessEnv
  resolveInstalledElectronExecutable?: () => Promise<string | null>
  resolveAgentBrowserBinary?: () => string | null | Promise<string | null>
}

type ExecutableProbe = 'ok' | 'missing' | 'not_executable'

class OrcadBrowserCleanupError extends AggregateError {}

async function cleanupFailedProvider(
  processHandle: { stop(): Promise<void> },
  startupError: unknown
): Promise<never> {
  try {
    await processHandle.stop()
  } catch (cleanupError) {
    throw new OrcadBrowserCleanupError([startupError, cleanupError], 'orcad_browser_cleanup_failed')
  }
  throw startupError
}

async function probeExecutable(path: string): Promise<ExecutableProbe> {
  const mode = process.platform === 'win32' ? constants.F_OK : constants.X_OK
  try {
    await access(path, mode)
    return 'ok'
  } catch {
    if (mode === constants.F_OK) {
      return 'missing'
    }
  }
  try {
    await access(path, constants.F_OK)
    return 'not_executable'
  } catch {
    return 'missing'
  }
}

export function installedElectronCandidates(
  platform: NodeJS.Platform,
  homePath: string,
  environment: NodeJS.ProcessEnv
): string[] {
  const joinPath = platform === 'win32' ? win32.join : posix.join
  if (platform === 'darwin') {
    return [
      '/Applications/Orca.app/Contents/MacOS/Orca',
      joinPath(homePath, 'Applications', 'Orca.app', 'Contents', 'MacOS', 'Orca')
    ]
  }
  if (platform === 'win32') {
    return [
      ...(environment.LOCALAPPDATA
        ? [joinPath(environment.LOCALAPPDATA, 'Programs', 'Orca', 'Orca.exe')]
        : []),
      ...(environment.ProgramFiles ? [joinPath(environment.ProgramFiles, 'Orca', 'Orca.exe')] : [])
    ]
  }
  const servedAppImage = environment[ORCA_SERVE_APPIMAGE_ENV]
  return [
    joinPath(homePath, '.local', 'bin', 'orca-ide'),
    '/usr/local/bin/orca-ide',
    '/usr/bin/orca-ide',
    '/opt/Orca/orca-ide',
    // Last: hosts where an installer copy already works keep it.
    ...(servedAppImage && posix.isAbsolute(servedAppImage) ? [servedAppImage] : [])
  ]
}

async function isScriptShim(path: string): Promise<boolean> {
  try {
    const handle = await open(await realpath(path), 'r')
    try {
      const head = Buffer.alloc(2)
      const { bytesRead } = await handle.read(head, 0, 2, 0)
      return bytesRead === 2 && head[0] === 0x23 && head[1] === 0x21
    } finally {
      await handle.close()
    }
  } catch {
    return true
  }
}

/** Require installer-owned paths or the AppImage serve runs from; never guess other AppImage locations. */
export async function resolveInstalledElectronExecutable(
  candidates: string[] = installedElectronCandidates(process.platform, homedir(), process.env)
): Promise<string | null> {
  for (const candidate of candidates) {
    if ((await probeExecutable(candidate)) === 'ok' && !(await isScriptShim(candidate))) {
      return candidate
    }
  }
  return null
}

async function startProvider(
  agentBrowserPath: string,
  launch: ExternalChromiumLaunch,
  userDataPath: string,
  signal?: AbortSignal
): Promise<OrcadBrowserProvider> {
  const processHandle = new ExternalChromiumBrowserProcess(agentBrowserPath, launch, userDataPath)
  try {
    await processHandle.start(signal)
  } catch (error) {
    return cleanupFailedProvider(processHandle, error)
  }
  return {
    kind: launch.provider,
    factory: (host) => processHandle.createCommands(host),
    isAvailable: () => processHandle.isAvailable(),
    stop: () => processHandle.stop()
  }
}

async function startElectronServeProvider(
  executablePath: string,
  userDataPath: string,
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
    identity: () => electronSidecarIdentity(processHandle),
    factory: (host) => processHandle.createCommands(host),
    isAvailable: () => processHandle.isAvailable(),
    stop: async () => {
      await installPark?.close()
      await processHandle.stop()
    }
  }
}

export async function resolveOrcadBrowserProvider(
  options: OrcadBrowserProviderOptions
): Promise<OrcadBrowserProvider | null> {
  const environment = options.environment ?? process.env
  if (options.signal?.aborted) {
    return null
  }
  await mkdir(options.userDataPath, { recursive: true, mode: 0o700 })

  const declined = (cause: RuntimeBrowserUnavailableCause): null => {
    setRuntimeBrowserUnavailableCause(cause)
    return null
  }

  const configuredEndpoint = environment.ORCA_BROWSER_CDP_URL?.trim()
  const endpoint = configuredEndpoint ? parseChromiumCdpEndpoint(configuredEndpoint) : null
  if (configuredEndpoint && !endpoint) {
    return declined({
      reason: 'chromium_start_failed',
      detail: 'ORCA_BROWSER_CDP_URL must be an HTTP(S) or WebSocket browser endpoint.'
    })
  }

  const installedElectronExecutable = endpoint
    ? null
    : await (options.resolveInstalledElectronExecutable ?? resolveInstalledElectronExecutable)()
  if (options.signal?.aborted) {
    return null
  }
  // Defer Electron failure: configured Chromium may succeed or provide a more actionable cause.
  let electronFailure: RuntimeBrowserUnavailableCause | null = null
  if (installedElectronExecutable) {
    try {
      setRuntimeBrowserUnavailableCause(null)
      return await startElectronServeProvider(
        installedElectronExecutable,
        options.userDataPath,
        options.signal,
        environment
      )
    } catch (error) {
      if (error instanceof OrcadBrowserCleanupError) {
        throw error
      }
      if (options.signal?.aborted) {
        return null
      }
      console.warn('[orcad] Installed Electron browser provider unavailable:', error)
      electronFailure = { reason: 'electron_start_failed', detail: errorMessage(error) }
    }
  }

  // Read configuration before probing drivers so missing drivers cannot look like missing configuration.
  const chromiumExecutable = environment.ORCA_BROWSER_EXECUTABLE?.trim()
  const launch: ExternalChromiumLaunch | null = endpoint
    ? { provider: 'chromium', cdpEndpoint: endpoint.href }
    : chromiumExecutable
      ? { provider: 'chromium', executablePath: chromiumExecutable }
      : null
  if (!launch) {
    return declined(electronFailure ?? { reason: 'unconfigured' })
  }

  const agentBrowserPath = await (
    options.resolveAgentBrowserBinary ?? resolveOrcadAgentBrowserBinary
  )()
  if (options.signal?.aborted) {
    return null
  }
  if (!agentBrowserPath) {
    return declined({ reason: 'driver_missing' })
  }

  if ('executablePath' in launch) {
    const probe = await probeExecutable(launch.executablePath)
    if (options.signal?.aborted) {
      return null
    }
    if (probe !== 'ok') {
      return declined({
        reason: probe === 'missing' ? 'executable_not_found' : 'executable_not_executable',
        detail: launch.executablePath
      })
    }
  }

  try {
    setRuntimeBrowserUnavailableCause(null)
    return await startProvider(agentBrowserPath, launch, options.userDataPath, options.signal)
  } catch (error) {
    if (error instanceof OrcadBrowserCleanupError && !endpoint) {
      throw error
    }
    if (options.signal?.aborted) {
      return null
    }
    if (endpoint) {
      return declined({
        reason: 'chromium_start_failed',
        detail: 'Could not connect to the browser configured by ORCA_BROWSER_CDP_URL.'
      })
    }
    console.warn('[orcad] External Chromium browser provider unavailable:', error)
    return declined({ reason: 'chromium_start_failed', detail: errorMessage(error) })
  }
}
