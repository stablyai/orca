import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { ElectronRequestFactory } from '../host/electron-client-request-fetch'
import { BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD } from '#shared/backend/backend-document-ipc'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  BackendBootstrapSchema,
  BACKEND_CAPABILITIES,
  BACKEND_PUBLIC_USAGE_METHOD,
  UsageCallParams
} from '#shared/backend/backend-service-contract'
import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS
} from '#shared/backend/backend-runtime-contract'
import { setDesktopCoreOwnerForProcess } from '#shared/backend/desktop-core-owner-switch'
import { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { agentTokenUsageDailySchema } from '#shared/telemetry/schemas/telemetry-agent-token-usage-schema'
import { backendMessagePort, type BackendNativePort } from './backend-message-port'
import { createBackendChildIpcParent, type BackendParentChannel } from './backend-ipc-port'
import { createDesktopBackendEnvironment } from './node-service-environment'
import { BackendDocumentPeers } from './backend-document-peers'
import { BackendServiceLifetime, activateBackendServices } from './service-composition'
import { acquireOrcadInstanceLock } from '../orcad/instance-lock/orcad-instance-lock'
import { OrcadInstanceLockError } from '../orcad/instance-lock/orcad-data-root-privacy'
import { ORCAD_SHUTDOWN_DEADLINE_MS } from '../orcad/host-lifecycle/managed-stop/orcad-stop-deadlines'
import { clearWindowsStdHandleInheritance } from '../startup/windows-startup/windows-std-handle-inheritance'
import { installWindowsIsolatedSpawner } from '../startup/windows-startup/windows-isolated-spawner'
import { scheduleCompileCacheRelease } from '../startup/compile-cache-release'
import { dropE2eSpawnLogOutsideE2e } from '../startup/testing/e2e-spawn-log-env'
import { ignoreInheritedWslHostsGateState } from '#shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { errorMessage } from '#shared/errors/error-message'
import type { createUsageService } from './usage-service'
import type { DesktopBackendRuntimeHost } from './backend-runtime-host'
import type { UsageWorktreeCatalog } from '../usage/usage-store-host'
import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { stripElectronJsFlagsFromExecArgv } from '../worker-threads/strip-electron-js-flags'
import { stripInternalCompileCacheEnv } from '#shared/runtime/internal-compile-cache-env'
import { classifyBackendStartupError } from '../bun-runtime/bun-aot-circuit-breaker'
import { markHostShuttingDown } from '../host/host-shutdown-state'
import { DESKTOP_OWNER_POLL_MS, watchDesktopOwner } from './backend-desktop-owner-watch'

declare const __ORCA_DESKTOP_AOT_USAGE_ONLY__: boolean | undefined

// A fatal V8 trap must crash, never spin on a JS fault-signal listener.
installFatalSignalListenerGuard()
stripElectronJsFlagsFromExecArgv()
stripInternalCompileCacheEnv()
dropE2eSpawnLogOutsideE2e()
clearWindowsStdHandleInheritance()
installWindowsIsolatedSpawner()
ignoreInheritedWslHostsGateState()

const parent: BackendParentChannel | undefined = process.parentPort ?? createBackendChildIpcParent()
if (!parent) {
  throw new Error('Backend must be launched by its desktop supervisor.')
}
let desktopRequest: ElectronRequestFactory | undefined
export function setDesktopRequest(request: ElectronRequestFactory): void {
  desktopRequest = request
}

const incarnation = randomUUID()
const lifetime = new BackendServiceLifetime()
const abort = new AbortController()
let acceptWorker: ((id: number, port?: BackendNativePort, error?: string) => void) | undefined
let control: BackendPortRpc | undefined
let usage: ReturnType<typeof createUsageService> | undefined
let runtimeHost: DesktopBackendRuntimeHost | undefined
const documents = new BackendDocumentPeers(
  incarnation,
  async (binding, method, params, signal) => {
    if (runtimeHost) {
      if (
        (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD ||
          method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) &&
        process.parentPort
      ) {
        return runtimeHost.invokeControl(method, params, signal, binding)
      }
      return runtimeHost.invokeDocument(binding, method, params, signal)
    }
    await usage!.ready
    return usage!.invoke(method, params, false, signal)
  },
  undefined,
  {
    onAdmit: (binding, send) => runtimeHost!.terminal.onAdmit(binding, send),
    onRetire: (binding, reason) => runtimeHost!.terminal.onRetire(binding, reason),
    closeRetired: (id) => runtimeHost?.terminal.closeRetired(id),
    onStream: (binding, frame) => runtimeHost!.terminal.onStream(binding, frame),
    invoke: (binding, method, params, signal) =>
      runtimeHost!.terminal.invoke(binding, method, params, signal)
  }
)
let stopping: Promise<void> | undefined
let booting = false
let startup: Promise<void> | undefined
// Linux: no bootstrap means main died before sending it, and a leaked IPC fd can hide that.
const bootstrapDeadline =
  process.platform === 'linux'
    ? setTimeout(() => void stop(), ORCAD_SHUTDOWN_DEADLINE_MS * 2)
    : undefined

const DOCUMENT_STOP_DRAIN_DEADLINE_MS = 1_500

function stop(reason: AgentSessionResumeTrigger = 'quit'): Promise<void> {
  stopping ??= (async () => {
    clearTimeout(bootstrapDeadline)
    const deadline = setTimeout(() => process.exit(1), ORCAD_SHUTDOWN_DEADLINE_MS)
    markHostShuttingDown()
    try {
      const draining = runtimeHost
        ? documents.drainAll(DOCUMENT_STOP_DRAIN_DEADLINE_MS)
        : documents.closeAll()
      abort.abort(new Error('Backend is stopping.'))
      await startup?.catch(() => {})
      await Promise.all([lifetime.stop(reason), draining])
      parent!.postMessage({ type: 'stopped', incarnation })
      clearTimeout(deadline)
      process.exit(0)
    } catch {
      console.error(`[backend ${incarnation}] Shutdown did not finish cleanly.`)
      process.exit(1)
    }
  })()
  return stopping
}
const requestStop = (): void => void stop()

async function acquireServiceLock(userDataPath: string) {
  // Room for an orphaned holder to notice its desktop is gone and finish stopping.
  const ownerWatchSlack = process.platform === 'linux' ? 2 * DESKTOP_OWNER_POLL_MS : 0
  const deadline = Date.now() + ORCAD_SHUTDOWN_DEADLINE_MS + ownerWatchSlack
  while (!abort.signal.aborted) {
    try {
      return acquireOrcadInstanceLock(join(userDataPath, 'backend-service'), {
        role: 'orcad',
        enforcePrivateDataRoot: false,
        onExclusivityLost: requestStop
      })
    } catch (error) {
      if (
        !(error instanceof OrcadInstanceLockError) ||
        error.code !== 'orcad_instance_lock_held' ||
        Date.now() >= deadline
      ) {
        throw error
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    }
  }
  throw abort.signal.reason
}

async function loadRuntime() {
  if (typeof __ORCA_DESKTOP_AOT_USAGE_ONLY__ === 'boolean' && __ORCA_DESKTOP_AOT_USAGE_ONLY__) {
    throw new Error('Desktop Bun AOT backend-entry supports only the usage role.')
  }
  if (process.versions.electron) {
    // Main loads startup and login-shell code before changing the V8 flags baked into cached bytecode.
    const { enableLinearRegexpFallback } =
      await import('../startup/chromium-policy/linear-regexp-fallback')
    await import('../shell-environment/hydrate-shell-path')
    enableLinearRegexpFallback()
  }
  return import('./backend-runtime-host')
}

let preparation: ReturnType<typeof loadRuntime> | undefined
let preparedHost: ReturnType<typeof createDesktopBackendEnvironment> | undefined

async function prepareRuntime(raw: unknown) {
  const config = BackendBootstrapSchema.parse(raw)
  if (!config.services.includes('runtime')) {
    throw new Error('Expected a runtime bootstrap.')
  }
  setDesktopCoreOwnerForProcess('backend')
  preparedHost = createDesktopBackendEnvironment(config)
  setAppEnvironment(preparedHost.environment)
  return loadRuntime()
}

async function bootstrap(raw: unknown, port: BackendNativePort): Promise<void> {
  if (booting) {
    port.close()
    throw new Error('Backend was already bootstrapped.')
  }
  booting = true
  clearTimeout(bootstrapDeadline)
  const config = BackendBootstrapSchema.parse(raw)
  if (
    config.requiredCapabilities.some(
      (capability) => !BACKEND_CAPABILITIES.some((offered) => offered === capability)
    )
  ) {
    throw new Error('Backend contract is unsupported.')
  }
  const isRuntime = config.services.includes('runtime')
  if (isRuntime && !preparation) {
    setDesktopCoreOwnerForProcess('backend')
  }
  const progress = (stage: string): void => {
    if (isRuntime && !stopping) {
      parent!.postMessage({ type: 'startup-progress', incarnation, stage })
    }
  }
  progress('bootstrap')
  await watchDesktopOwner(config.desktopOwner, () => {
    console.error(`[backend ${incarnation}] Desktop process is gone; stopping.`)
    void stop()
  })
  abort.signal.throwIfAborted()
  const host = preparedHost ?? createDesktopBackendEnvironment(config)
  if (!preparedHost) {
    setAppEnvironment(host.environment)
  }
  control = new BackendPortRpc(
    backendMessagePort(port),
    incarnation,
    async (method, params, signal) => {
      if (method === 'backend.stop') {
        void stop()
        return null
      }
      if (runtimeHost) {
        return runtimeHost.invokeControl(method, params, signal)
      }
      if (!usage) {
        throw new Error(
          isRuntime
            ? 'Orca backend is still starting. Try again shortly.'
            : 'Usage is still starting. Try again shortly.'
        )
      }
      await usage.ready
      // Paired clients reach usage through main's runtime RPC, with a renderer's privileges.
      if (method === BACKEND_PUBLIC_USAGE_METHOD) {
        const call = UsageCallParams.parse(params)
        return usage.invoke(call.method, call.params, false, signal)
      }
      return usage.invoke(method, params, true, signal)
    },
    requestStop,
    undefined,
    isRuntime ? { limits: BACKEND_RUNTIME_RPC_LIMITS } : undefined
  )
  progress('service-lock')
  const lock = await acquireServiceLock(config.paths.userData)
  // Release only after services and their worker writers have retired.
  lifetime.add(({ failed }) => {
    if (!failed) {
      lock.release()
    }
  })
  abort.signal.throwIfAborted()
  lifetime.add(() => host.runQuitHandlers())
  progress('activate')
  await activateBackendServices({
    supervised: true,
    // Runtime role is supervised via in-flight stall probes + SIGKILL escalation with zero idle timers.
    watchdog: !isRuntime,
    registerCleanup: (cleanup) => lifetime.add(cleanup),
    activate: async (registerCleanup) => {
      if (isRuntime) {
        if (
          typeof __ORCA_DESKTOP_AOT_USAGE_ONLY__ !== 'boolean' ||
          !__ORCA_DESKTOP_AOT_USAGE_ONLY__
        ) {
          const { startDesktopBackendRuntimeHost } = await (preparation ?? loadRuntime())
          abort.signal.throwIfAborted()
          runtimeHost = await startDesktopBackendRuntimeHost({
            incarnation,
            config,
            desktopRequest,
            control: control!,
            registerWorkerReceiver: (receive) => {
              acceptWorker = receive
            },
            abortSignal: abort.signal,
            progress,
            registerCleanup,
            runQuitHandlers: () => host.runQuitHandlers()
          })
          return
        }
        throw new Error('Desktop Bun AOT backend-entry supports only the usage role.')
      }
      const { createUsageService } = await import('./usage-service')
      abort.signal.throwIfAborted()
      // Stopping cancels reads main is still serving instead of holding shutdown on them.
      const call = (method: string, params?: unknown) => control!.call(method, params, abort.signal)
      usage = createUsageService({
        signal: abort.signal,
        userDataPath: config.paths.userData,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private control peer returns the catalog directly from its typed Store adapter.
        readCatalog: async () => (await call('usage.catalog')) as UsageWorktreeCatalog,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private control peer returns the account owner's typed string array.
        claudeProfileDirs: async () => (await call('usage.claudeProfileDirs')) as string[],
        openCodeAccountDataDirs: async () => {
          const dirs = await call('usage.openCodeAccountDataDirs')
          return Array.isArray(dirs) ? dirs.filter((dir) => typeof dir === 'string') : []
        },
        telemetry: {
          isEnabled: async () => (await call('usage.telemetry.enabled')) === true,
          capture: async (totals) =>
            (await call(
              'usage.telemetry.captureDaily',
              agentTokenUsageDailySchema.parse(totals)
            )) === true
        }
      })
      registerCleanup(() => usage!.stop())
      await usage.ready
    }
  })
  abort.signal.throwIfAborted()
  parent!.postMessage({
    type: 'ready',
    protocol: 1,
    capabilities: BACKEND_CAPABILITIES,
    incarnation,
    build: config.build
  })
  if (isRuntime && process.versions.electron) {
    scheduleCompileCacheRelease({ signal: abort.signal })
  }
}

function failStartup(error: unknown): void {
  if (stopping) {
    return
  }
  const code = error instanceof Error && 'code' in error ? ` (${String(error.code)})` : ''
  const reason = errorMessage(error)
  const errorCode = classifyBackendStartupError(error, abort.signal.aborted)
  console.error(`[backend ${incarnation}] Startup failed: ${reason}${code}`)
  parent!.postMessage({ type: 'failed', incarnation, errorCode })
  void stop()
}

parent.on('message', (event) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the owning desktop can send parent messages; every consumed field is validated below.
  const message = event.data as {
    type?: unknown
    config?: unknown
    id?: unknown
    error?: unknown
    document?: unknown
    reason?: unknown
  }
  const [port, ...surplus] = event.ports
  for (const extra of surplus) {
    extra.close()
  }
  if (message?.type === 'heavy-worker' && typeof message.id === 'number' && acceptWorker) {
    acceptWorker(message.id, port, typeof message.error === 'string' ? message.error : undefined)
    return
  }
  if (message?.type === 'stop') {
    port?.close()
    void stop(message.reason === 'update' ? 'update' : 'quit')
    return
  }
  if (message?.type === 'prepare-runtime' && !port && !preparation && !booting && !stopping) {
    preparation = prepareRuntime(message.config)
    void preparation.catch(failStartup)
    return
  }
  if (message?.type === 'bootstrap' && port && !stopping) {
    startup = bootstrap(message.config, port)
    void startup.catch(failStartup)
    return
  }
  if (
    message?.type === 'retire' &&
    typeof message.document === 'string' &&
    (message.reason === 'replaced' || message.reason === 'closed')
  ) {
    documents.retire(message.document, message.reason)
    port?.close()
    return
  }
  if (message?.type === 'client' && port && (usage || runtimeHost) && !stopping) {
    documents.admit(message, backendMessagePort(port), !!runtimeHost)
    return
  }
  port?.close()
})
process.on('SIGTERM', requestStop)
process.on('SIGINT', requestStop)
