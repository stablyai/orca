import { MessageChannelMain, utilityProcess, type UtilityProcess } from 'electron'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { BackendPortRpc, type BackendChannelLimits } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_UTILITY_PROCESS_NAME,
  type BackendSupervisorRole
} from '../../shared/backend/backend-service-contract'
import { backendMessagePort } from '../backend/backend-message-port'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import {
  createBackendDesktopCapabilities,
  isBackendReadyMessage,
  isBackendStartupProgressMessage,
  terminateBackendChild,
  type BackendChildMessage
} from './backend-desktop-capabilities'
import { sendBackendBootstrap } from './backend-bootstrap'
import {
  backendDisconnectedMessage,
  backendStartFailedMessage,
  backendUnavailableTimeoutMessage,
  createProgressTimer,
  createUnrefOneShotTimer
} from './backend-supervisor-state'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'

export type SpawnBackendChildArgs = {
  role: BackendSupervisorRole
  store: UsageWorktreeSource
  rpcLimits?: BackendChannelLimits
  stallTimeoutMs: number
  probeTimeoutMs?: number
  startupTimeoutMs: number
  killExitGraceMs: number
  isCurrentChild: (child: UtilityProcess) => boolean
  isDesiredRunning: () => boolean
  isIdleRetired: (child: UtilityProcess) => boolean
  onRegisterFailedStartupDisposer: (
    child: UtilityProcess,
    ready: Promise<void>,
    dispose: () => void
  ) => void
  onReady: (child: UtilityProcess, incarnation: string) => void
  onChildExited: (child: UtilityProcess) => void
}

export type SpawnedBackendChild = {
  child: UtilityProcess
  control: BackendPortRpc
  ready: Promise<void>
  exited: Promise<void>
}

export function spawnBackendChild(args: SpawnBackendChildArgs): SpawnedBackendChild {
  const { port1, port2 } = new MessageChannelMain()
  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'backend-entry.js'
  )
  const child = utilityProcess.fork(entry, [], {
    serviceName: BACKEND_UTILITY_PROCESS_NAME,
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let isReady = false
  let incarnation: string | undefined
  let settled = false
  let disposed = false
  let exitHandled = false
  let settleExit!: () => void
  let failed!: (error: Error) => void
  const exited = new Promise<void>((resolve) => {
    settleExit = resolve
  })
  const exitFallback = createUnrefOneShotTimer(args.killExitGraceMs, () => finalizeExit(null))
  const startupTimer = createProgressTimer(args.startupTimeoutMs, () => {
    failed(new Error(backendUnavailableTimeoutMessage(args.role)))
    if (args.isCurrentChild(child)) {
      child.kill()
      exitFallback.arm()
    }
  })
  const control = new BackendPortRpc(
    backendMessagePort(port1),
    'desktop',
    createBackendDesktopCapabilities(args.store),
    undefined,
    undefined,
    {
      limits: args.rpcLimits,
      stallTimeoutMs: args.stallTimeoutMs,
      probeTimeoutMs: args.probeTimeoutMs,
      onStall: () => {
        if (
          args.isCurrentChild(child) &&
          args.isDesiredRunning() &&
          (args.role !== 'runtime' || isReady)
        ) {
          terminateBackendChild(child, control)
          exitFallback.arm()
        }
      }
    }
  )
  let childPid = child.pid
  child.once('spawn', () => {
    childPid = child.pid
    if (!args.isCurrentChild(child) || !args.isDesiredRunning()) {
      child.kill()
    }
  })
  const finalizeExit = (code: number | null): void => {
    if (exitHandled) {
      return
    }
    exitHandled = true
    startupTimer.clear()
    exitFallback.clear()
    recordDurableCrashBreadcrumb('backend_process_exited', {
      pid: childPid ?? null,
      incarnation: incarnation ?? null,
      exitCode: code,
      expected: disposed || args.isIdleRetired(child) || !args.isDesiredRunning()
    })
    failed(new Error(backendDisconnectedMessage(args.role)))
    args.onChildExited(child)
    settleExit()
  }
  const requiredCapabilities = args.role === 'runtime' ? ['usage', 'runtime'] : ['usage']
  const ready = new Promise<void>((resolve, reject) => {
    failed = (error) => {
      if (settled) {
        return
      }
      settled = true
      startupTimer.clear()
      args.onRegisterFailedStartupDisposer(child, ready, () => {
        disposed = true
        startupTimer.clear()
        exitFallback.clear()
        terminateBackendChild(child, control)
      })
      reject(error)
    }
    child.on('message', (message: BackendChildMessage) => {
      if (!args.isCurrentChild(child) || settled || !args.isDesiredRunning()) {
        return
      }
      if (args.role === 'runtime' && isBackendStartupProgressMessage(message)) {
        incarnation = message.incarnation
        startupTimer.arm()
        return
      }
      if (isBackendReadyMessage(message, requiredCapabilities)) {
        isReady = true
        incarnation = message.incarnation
        settled = true
        startupTimer.clear()
        control.notePeerActivity()
        args.onReady(child, incarnation)
        resolve()
      } else if (message.type === 'failed') {
        failed(new Error(backendStartFailedMessage(args.role)))
        child.kill()
        exitFallback.arm()
      }
    })
  })
  startupTimer.arm()
  child.stderr?.on('data', (chunk: Buffer) =>
    console.warn(`[backend] ${chunk.toString().slice(0, 16_384)}`)
  )
  child.on('error', () => failed(new Error(backendStartFailedMessage(args.role))))
  child.once('exit', (code) => finalizeExit(code))
  sendBackendBootstrap(child, port2, () => args.isCurrentChild(child), args.role)
  return { child, control, ready, exited }
}
