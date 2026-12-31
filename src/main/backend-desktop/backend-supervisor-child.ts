import { hostedBrowserDisconnected, hostedBrowserReady } from './backend-hosted-browser-control'
import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { spawnProcess } from '@orca/process-host'
import { dirname } from 'node:path'
import { MessageChannelMain, session, utilityProcess, type UtilityProcess } from 'electron'
import { handleElectronProxyLogin } from '../network/electron-proxy-credentials'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { scheduleCrashpadDumpPrune } from '../crash-reporting/capture/crashpad-capture'
import { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import {
  desktopAppResourcesPathEnv,
  resolveDevBunAotCoreRuntimePath,
  resolveReadyDesktopBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { createBackendParentIpcBridge } from '../backend/backend-ipc-port'
import {
  BACKEND_UTILITY_PROCESS_NAME,
  type BackendSupervisorRole
} from '#shared/backend/backend-service-contract'
import { BACKEND_RUNTIME_RPC_LIMITS } from '#shared/backend/backend-runtime-contract'
import { backendMessagePort } from '../backend/backend-message-port'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import {
  createBackendDesktopCapabilities,
  forceKillBackendPid,
  isBackendProcessAlive,
  isBackendReadyMessage,
  isBackendStartupProgressMessage,
  stopBackendUtilityChild,
  terminateBackendChild,
  type BackendChildMessage
} from './backend-desktop-capabilities'
import { createBackendSpeechProcesses } from './backend-speech-processes'
import { createBackendHeavyWorkers } from '../host/electron-utility-worker-hosts'
import { sendBackendBootstrap } from './backend-bootstrap'
import { withInheritedWorkerCompileCacheEnv } from '../worker-threads/worker-compile-cache-env'
import {
  backendRoleMessages,
  createChildExitWatcher,
  createResettableTimer,
  type BackendSupervisorOptions
} from './backend-supervisor-state'
import {
  recordBunAotStartupFailure,
  startBunAotHelperHealthProbe
} from '../bun-runtime/bun-aot-runtime-health'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'

function forkBackend(role: BackendSupervisorRole, startedAt: number) {
  // The shipped Bun AOT binary has only the usage role; the core needs an explicit dev build.
  const desktopAotRuntime =
    role === 'usage' ? resolveReadyDesktopBunAotRuntimePath() : resolveDevBunAotCoreRuntimePath()
  const runtimeSession = !desktopAotRuntime && role === 'runtime' ? session.defaultSession : null
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    runtimeSession ? 'electron-backend-entry.js' : 'backend-entry.js'
  )
  const healthProbe = startBunAotHelperHealthProbe('backend', Boolean(desktopAotRuntime))
  const bridge = desktopAotRuntime
    ? (() => {
        try {
          return createBackendParentIpcBridge(
            spawnProcess({
              program: desktopAotRuntime,
              args: buildOrcaInternalChildArgs('backend-entry'),
              cwd: dirname(desktopAotRuntime),
              stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
              env: (() => {
                const env = {
                  ...process.env,
                  ...withInheritedWorkerCompileCacheEnv().env,
                  ...desktopAppResourcesPathEnv()
                }
                deleteEnvKeys(env, ['BUN_OPTIONS', 'BUN_BE_BUN'])
                env.BUN_OPTIONS = '--smol'
                return env
              })()
            })
          )
        } catch (error) {
          const code =
            error instanceof Error && 'code' in error && typeof error.code === 'string'
              ? error.code
              : null
          recordBunAotStartupFailure('backend', code ? `spawn_error_${code}` : 'spawn_error', {
            elapsedMs: performance.now() - startedAt
          })
          throw error
        }
      })()
    : null
  const child = bridge
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBackendParentIpcBridge implements every UtilityProcess method and event consumed by the supervisor.
      (bridge as unknown as UtilityProcess)
    : utilityProcess.fork(entry, [], {
        ...(runtimeSession
          ? { session: runtimeSession, respondToAuthRequestsFromMainProcess: true }
          : {}),
        serviceName: BACKEND_UTILITY_PROCESS_NAME,
        // Cap V8 young-gen semi-spaces via --js-flags (Electron utilityProcess ignores bare V8 flags): 4 MB for usage, 8 MB for runtime (matches ORCAD_RUNTIME_V8_FLAGS).
        execArgv: [
          role === 'usage'
            ? '--js-flags=--max-semi-space-size=4'
            : '--js-flags=--max-semi-space-size=8'
        ],
        ...withInheritedWorkerCompileCacheEnv(
          process.env,
          role === 'runtime' ? { portable: true } : undefined
        ),
        stdio: ['ignore', 'ignore', 'pipe']
      })
  return { child, bridge, healthProbe, runtimeSession }
}

export function spawnBackendChild(args: {
  windowRestoresTerminals: boolean
  role: BackendSupervisorRole
  store: UsageWorktreeSource | null
  options?: BackendSupervisorOptions
  stallTimeoutMs: number
  startupTimeoutMs: number
  killExitGraceMs: number
  isCurrent: (child: UtilityProcess) => boolean
  isDesiredRunning: () => boolean
  isIdleRetired: (child: UtilityProcess) => boolean
  onDisposer: (child: UtilityProcess, ready: Promise<void>, dispose: () => boolean) => void
  onReady: (child: UtilityProcess, incarnation: string) => void
  onExited: (child: UtilityProcess) => void
}) {
  const msg = backendRoleMessages(args.role)
  const startedAt = performance.now()
  const { port1, port2 } = new MessageChannelMain()
  let disposeSpeech: (() => void) | undefined
  const control: BackendPortRpc = new BackendPortRpc(
    backendMessagePort(port1),
    'desktop',
    createBackendDesktopCapabilities(
      args.store,
      undefined,
      args.options?.onRuntimeControl,
      args.role === 'runtime'
        ? { handle: (params) => heavyWorkers?.handle(params) ?? null }
        : undefined,
      () => control,
      args.role === 'runtime' ? (params) => speech.handle(params) : undefined
    ),
    () => {
      hostedBrowserDisconnected(control)
      disposeSpeech?.()
    },
    undefined,
    {
      limits:
        args.options?.rpcLimits ??
        (args.role === 'runtime' ? BACKEND_RUNTIME_RPC_LIMITS : undefined),
      stallTimeoutMs: args.stallTimeoutMs,
      probeTimeoutMs: args.options?.probeTimeoutMs,
      onStall: () => {
        if (args.isDesiredRunning() && (args.role !== 'runtime' || isReady)) {
          killAndWatch()
        }
      }
    }
  )
  let processHandle
  try {
    processHandle = forkBackend(args.role, startedAt)
  } catch (error) {
    control.close()
    port2.close()
    throw error
  }
  const { child, bridge, healthProbe, runtimeSession } = processHandle
  if (runtimeSession) {
    child.on('login', (event, details, authInfo, callback) => {
      if (details.firstAuthAttempt && args.isCurrent(child)) {
        handleElectronProxyLogin(event, null, details, authInfo, callback, runtimeSession)
      }
    })
  }
  const speech = createBackendSpeechProcesses(
    child,
    () => !!runtimeSession && args.isCurrent(child)
  )
  disposeSpeech = speech.dispose
  const heavyWorkers = args.role === 'runtime' ? createBackendHeavyWorkers(child) : undefined
  let isReady = false,
    settled = false,
    disposed = false,
    exitHandled = false,
    startupFailureRecorded = false
  const recordUnexpectedAotStartupFailure = (reason: string, exitCode?: number | null): void => {
    if (
      bridge !== null &&
      !isReady &&
      !startupFailureRecorded &&
      !disposed &&
      !args.isIdleRetired(child) &&
      args.isDesiredRunning()
    ) {
      startupFailureRecorded = true
      recordBunAotStartupFailure('backend', reason, {
        elapsedMs: performance.now() - startedAt,
        exitCode
      })
    }
  }
  let incarnation: string | undefined
  let childPid = child.pid
  let closeOwnerWatch: (() => void) | undefined
  let settleExit!: () => void
  let failed!: (error: Error) => void
  const exited = new Promise<void>((resolve) => {
    settleExit = resolve
  })
  const exitWatcher = createChildExitWatcher({
    getPid: () => childPid,
    isCurrent: () => args.isCurrent(child),
    isAlive: args.options?.isProcessAlive ?? isBackendProcessAlive,
    forceKill: args.options?.forceKillPid ?? forceKillBackendPid,
    killChild: () => terminateBackendChild(child, control),
    killExitGraceMs: args.killExitGraceMs,
    killConfirmMs: args.options?.killConfirmMs ?? 250,
    onConfirmedDead: () => finalizeExit(null)
  })
  const killAndWatch = (): void => {
    if (args.isCurrent(child)) {
      terminateBackendChild(child, control)
      exitWatcher.armFallback()
    }
  }
  const clearAll = (): void => (startupTimer.clear(), exitWatcher.clear(), closeOwnerWatch?.())
  const startupTimer = createResettableTimer(
    args.startupTimeoutMs,
    () => (
      recordUnexpectedAotStartupFailure('startup_timeout'),
      failed(new Error(msg.unavailableTimeout)),
      killAndWatch()
    )
  )
  child.once('spawn', () => {
    childPid = child.pid
    if (!args.isCurrent(child) || !args.isDesiredRunning() || (settled && !isReady)) {
      child.kill()
    }
  })
  const finalizeExit = (code: number | null): void => {
    if (exitHandled) {
      return
    }
    exitHandled = true
    hostedBrowserDisconnected(control)
    speech.dispose()
    heavyWorkers?.dispose()
    clearAll()
    const expected = disposed || args.isIdleRetired(child) || !args.isDesiredRunning()
    recordUnexpectedAotStartupFailure('exit_before_ready', bridge ? bridge.rawExitCode : code)
    if (!expected) {
      if (args.role === 'runtime' && !bridge && code !== 0) {
        scheduleCrashpadDumpPrune()
      }
      healthProbe.markExited(
        bridge ? { code: bridge.rawExitCode, signal: bridge.rawExitSignal } : { code, signal: null }
      )
    }
    recordDurableCrashBreadcrumb('backend_process_exited', {
      pid: childPid ?? null,
      incarnation: incarnation ?? null,
      exitCode: code,
      expected
    })
    failed(new Error(msg.disconnected))
    args.onExited(child)
    settleExit()
  }
  const requiredCaps = args.role === 'runtime' ? ['usage', 'runtime'] : ['usage']
  const ready = new Promise<void>((resolve, reject) => {
    failed = (error) => {
      if (settled) {
        return
      }
      settled = true
      recordUnexpectedAotStartupFailure('startup_failed')
      startupTimer.clear()
      args.onDisposer(child, ready, () =>
        exitWatcher.ensureDeadForRetry()
          ? ((disposed = true), clearAll(), terminateBackendChild(child, control), true)
          : false
      )
      reject(error)
    }
    child.on('message', (message: BackendChildMessage) => {
      if (!args.isCurrent(child) || settled || !args.isDesiredRunning()) {
        return
      }
      if (args.role === 'runtime' && isBackendStartupProgressMessage(message)) {
        incarnation = message.incarnation
        startupTimer.arm()
      } else if (isBackendReadyMessage(message, requiredCaps)) {
        isReady = true
        incarnation = message.incarnation
        settled = true
        startupTimer.clear()
        healthProbe.markReady(childPid ?? child.pid, () => !exitHandled)
        control.notePeerActivity()
        if (args.role === 'runtime') {
          hostedBrowserReady(control)
        }
        args.onReady(child, incarnation)
        resolve()
      } else if (message.type === 'failed') {
        const detail =
          typeof message.errorCode === 'string' && message.errorCode.length > 0
            ? `failed_${message.errorCode}`
            : 'child_failed'
        recordUnexpectedAotStartupFailure(detail)
        failed(new Error(msg.startFailed))
        killAndWatch()
      }
    })
  })
  child.on('error', (error: unknown) => {
    const code =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : null
    recordUnexpectedAotStartupFailure(code ? `child_error_${code}` : 'child_error')
    failed(new Error(msg.startFailed))
    killAndWatch()
  })
  child.once('exit', (code) => finalizeExit(code))
  const bootstrapFailed = (): void => {
    if (!settled && args.isCurrent(child)) {
      failed(new Error(msg.startFailed))
      killAndWatch()
    }
  }
  startupTimer.arm()
  child.stderr?.on('data', (chunk: Buffer) =>
    console.warn(`[backend] ${chunk.toString().slice(0, 16_384)}`)
  )
  closeOwnerWatch = sendBackendBootstrap(
    child,
    port2,
    () => args.isCurrent(child),
    args.role,
    args.options,
    bootstrapFailed,
    args.windowRestoresTerminals
  )
  const stop = (deadlineMs: number, reason: AgentSessionResumeTrigger): Promise<void> =>
    stopBackendUtilityChild({
      child,
      control,
      closeOwnerWatch,
      exited,
      isCurrentChild: args.isCurrent,
      deadlineMs,
      reason
    })
  return { child, control, ready, exited, stop }
}
