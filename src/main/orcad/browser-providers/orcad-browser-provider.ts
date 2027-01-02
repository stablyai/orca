import { access, mkdir, open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  setRuntimeBrowserUnavailableCause,
  type RuntimeBrowserCommandsFactory,
  type RuntimeBrowserIdentity,
  type RuntimeBrowserUnavailableCause
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { ExternalChromiumBrowserProcess } from './chromium/external-chromium-browser-process'
import type { ExternalChromiumLaunch } from './chromium/external-chromium-browser-session'
import { windowsRegisteredInstallDirectories } from '../../windows/windows-registered-install-directories'
import {
  resolveOrcadAgentBrowserBinary,
  resolveOrcadAgentBrowserBinaryAsync
} from './orcad-agent-browser-binary'
import { ElectronServeBrowserProcess } from './electron/electron-serve-browser-process'
import { electronSidecarIdentity } from './electron/electron-sidecar-identity'
import {
  openWindowsBrowserInstallPark,
  watchOrcadBrowserInstallPark
} from './orcad-browser-install-park'
import { openServeBundlePark } from '#shared/remote-runtime/serve-supervisor/serve-bundle-park'
import {
  isProcessAlive,
  ORCAD_BROWSER_PARK_LABEL
} from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { errorMessage } from '#shared/errors/error-message'
import { ORCA_SERVE_APPIMAGE_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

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
  /** Owning workspace of a live tab registered in this browser provider. */
  getWorktreeIdForTab?(browserPageId: string): string | undefined
  identity?(): RuntimeBrowserIdentity | null
  /** Live open page count owned by this provider; 0 permits idle shutdown in on-demand mode. */
  getOpenPageCount?(): number
  /** Subscribe to open-page changes so idle shutdown can arm or cancel reactively. */
  onActivityChanged?(listener: () => void): () => void
  /** Subscribe to unexpected process exit so the controller resets cleanly to stopped. */
  onUnexpectedExit?(listener: () => void): () => void
  stop(): Promise<void>
}

export type OrcadBrowserProbeResult =
  | { available: true; kind: 'electron' | 'chromium'; executablePath: string }
  | { available: false; kind: null; cause: RuntimeBrowserUnavailableCause | null }

export type OrcadBrowserProviderOptions = {
  userDataPath: string
  signal?: AbortSignal
  environment?: NodeJS.ProcessEnv
  resolveInstalledElectronExecutable?: () => Promise<string | null>
  resolveAgentBrowserBinary?: () => string | null | Promise<string | null>
}

type ExecutableProbe = 'ok' | 'missing' | 'not_executable'

export class OrcadBrowserCleanupError extends AggregateError {}

async function cleanupFailedProvider(
  processHandle: { pid?(): number | null; stop(): Promise<void> },
  startupError: unknown
): Promise<never> {
  const pid = processHandle.pid?.() ?? null
  try {
    await processHandle.stop()
  } catch (cleanupError) {
    throw new OrcadBrowserCleanupError([startupError, cleanupError], 'orcad_browser_cleanup_failed')
  }
  if (pid !== null && isProcessAlive(pid)) {
    throw new OrcadBrowserCleanupError(
      [startupError, new Error(`Browser sidecar pid ${pid} did not exit during cleanup`)],
      'orcad_browser_cleanup_failed'
    )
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

async function executableExists(path: string): Promise<boolean> {
  return (await probeExecutable(path)) === 'ok'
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
      ...windowsRegisteredInstallDirectories().map((dir) => joinPath(dir, 'Orca.exe')),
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
    if ((await executableExists(candidate)) && !(await isScriptShim(candidate))) {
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
    getWorktreeIdForTab: (browserPageId) => processHandle.getWorktreeIdForTab(browserPageId),
    getOpenPageCount: () => processHandle.getOpenPageCount(),
    onActivityChanged: (listener) => processHandle.onActivityChanged(listener),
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
    getOpenPageCount: () => processHandle.getOpenPageCount(),
    onActivityChanged: (listener) => processHandle.onActivityChanged(listener),
    onUnexpectedExit: (listener) => processHandle.onUnexpectedExit(listener),
    identity: () => electronSidecarIdentity(processHandle),
    factory: (host) => processHandle.createCommands(host),
    isAvailable: () => processHandle.isAvailable(),
    stop: async () => {
      await installPark?.close()
      await processHandle.stop()
    }
  }
}

/** Check browser binary availability asynchronously without spawning Electron, Xvfb, or Chromium. */
export async function probeOrcadBrowserProvider(
  options: OrcadBrowserProviderOptions
): Promise<OrcadBrowserProbeResult> {
  const environment = options.environment ?? process.env
  if (options.signal?.aborted) {
    return { available: false, kind: null, cause: null }
  }
  const unavailable = (cause: RuntimeBrowserUnavailableCause): OrcadBrowserProbeResult => {
    setRuntimeBrowserUnavailableCause(cause)
    return { available: false, kind: null, cause }
  }

  const installedElectronExecutable = await (
    options.resolveInstalledElectronExecutable ?? resolveInstalledElectronExecutable
  )()
  if (options.signal?.aborted) {
    return { available: false, kind: null, cause: null }
  }
  if (installedElectronExecutable) {
    setRuntimeBrowserUnavailableCause(null)
    return { available: true, kind: 'electron', executablePath: installedElectronExecutable }
  }

  const chromiumExecutable = environment.ORCA_BROWSER_EXECUTABLE?.trim()
  if (!chromiumExecutable) {
    return unavailable({ reason: 'unconfigured' })
  }

  const agentBrowserPath = await (
    options.resolveAgentBrowserBinary ?? resolveOrcadAgentBrowserBinaryAsync
  )()
  if (options.signal?.aborted) {
    return { available: false, kind: null, cause: null }
  }
  if (!agentBrowserPath) {
    return unavailable({ reason: 'driver_missing' })
  }

  const probe = await probeExecutable(chromiumExecutable)
  if (options.signal?.aborted) {
    return { available: false, kind: null, cause: null }
  }
  if (probe !== 'ok') {
    return unavailable({
      reason: probe === 'missing' ? 'executable_not_found' : 'executable_not_executable',
      detail: chromiumExecutable
    })
  }
  setRuntimeBrowserUnavailableCause(null)
  return { available: true, kind: 'chromium', executablePath: chromiumExecutable }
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

  const installedElectronExecutable = await (
    options.resolveInstalledElectronExecutable ?? resolveInstalledElectronExecutable
  )()
  if (options.signal?.aborted) {
    return null
  }
  // Defer Electron failure: configured Chromium may succeed or provide a more actionable cause.
  let electronFailure: RuntimeBrowserUnavailableCause | null = null
  if (installedElectronExecutable) {
    try {
      const started = await startElectronServeProvider(
        installedElectronExecutable,
        options.userDataPath,
        options.signal,
        environment
      )
      if (started.isAvailable()) {
        setRuntimeBrowserUnavailableCause(null)
      }
      return started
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
  if (!chromiumExecutable) {
    return declined(electronFailure ?? { reason: 'unconfigured' })
  }

  const agentBrowserPath = await (
    options.resolveAgentBrowserBinary ?? resolveOrcadAgentBrowserBinary
  )()
  if (!agentBrowserPath) {
    return declined({ reason: 'driver_missing' })
  }

  const probe = await probeExecutable(chromiumExecutable)
  if (options.signal?.aborted) {
    return null
  }
  if (probe !== 'ok') {
    return declined({
      reason: probe === 'missing' ? 'executable_not_found' : 'executable_not_executable',
      detail: chromiumExecutable
    })
  }

  try {
    const started = await startProvider(
      agentBrowserPath,
      { executablePath: chromiumExecutable, provider: 'chromium' },
      options.userDataPath,
      options.signal
    )
    setRuntimeBrowserUnavailableCause(null)
    return started
  } catch (error) {
    if (error instanceof OrcadBrowserCleanupError) {
      throw error
    }
    if (options.signal?.aborted) {
      return null
    }
    console.warn('[orcad] External Chromium browser provider unavailable:', error)
    return declined({ reason: 'chromium_start_failed', detail: errorMessage(error) })
  }
}
