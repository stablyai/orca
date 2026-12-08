import { app, ipcMain, type UtilityProcess, type WebContents } from 'electron'
import type { BackendChannelLimits, BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_PORT_REQUEST,
  type AutomationUsageClient,
  type BackendConnectionState,
  type BackendSupervisorRole
} from '../../shared/backend/backend-service-contract'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { ManagedOrcadEventWindow } from '../managed-server/lifecycle/orcad-managed-event-window'
import { ORCAD_SHUTDOWN_DEADLINE_MS } from '../orcad/host-lifecycle/managed-stop/orcad-stop-deadlines'
import {
  BackendIdleStopTimer,
  listTrustedBackendWindows,
  stopBackendUtilityChild,
  terminateBackendChild
} from './backend-desktop-capabilities'
import { BackendDocumentPortBroker } from './backend-document-port-broker'
import { spawnBackendChild } from './backend-supervisor-child'
import {
  BackendConnectionStateTracker,
  backendDisconnectedMessage,
  backendStartFailedMessage,
  computeDisconnectedConnectionState,
  type TrustedWindowProvider
} from './backend-supervisor-state'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'

export { captureBackendBootstrap } from './backend-bootstrap'
import { capturedBootstrap } from './backend-bootstrap'

/** In-flight RPC stall timeout; no timer runs while the backend is idle. */
export const BACKEND_RPC_STALL_TIMEOUT_MS = 30_000
const DEFAULT_RESTART_BASE_DELAY_MS = 250
const DEFAULT_MAX_RESTARTS_IN_WINDOW = 3

export type BackendSupervisorOptions = {
  role?: BackendSupervisorRole
  rpcLimits?: BackendChannelLimits
  stallTimeoutMs?: number
  probeTimeoutMs?: number
  startupProgressTimeoutMs?: number
  killExitGraceMs?: number
  restartBaseDelayMs?: number
  maxRestartsInWindow?: number
  listTrustedWindows?: TrustedWindowProvider
}

export class BackendSupervisor {
  readonly role: BackendSupervisorRole
  private child: UtilityProcess | null = null
  private control: BackendPortRpc | null = null
  private ready: Promise<void> | null = null
  private disposeFailedStartup?: () => void
  private desiredRunning = true
  private exited: Promise<void> = Promise.resolve()
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private readonly failures = new ManagedOrcadEventWindow(10 * 60_000, Date.now)
  private incarnation: string | undefined
  private readonly documents: BackendDocumentPortBroker
  private readonly connectionTracker: BackendConnectionStateTracker
  private readonly idleStop = new BackendIdleStopTimer()
  private readonly idleRetired = new WeakSet<UtilityProcess>()
  private readonly restartBaseDelayMs: number
  private readonly maxRestartsInWindow: number
  private readonly startupTimeoutMs: number
  private readonly killExitGraceMs: number
  private activeControlCalls = 0
  private stopping?: Promise<void>

  private readonly retireRenderer = (_event: unknown, contents: WebContents): void =>
    this.documents.retireContents(contents.id)

  constructor(
    private readonly store: UsageWorktreeSource,
    private readonly options?: BackendSupervisorOptions
  ) {
    if (!capturedBootstrap) {
      throw new Error('Backend paths were not captured during preflight.')
    }
    this.role = options?.role ?? (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND ? 'runtime' : 'usage')
    this.restartBaseDelayMs = options?.restartBaseDelayMs ?? DEFAULT_RESTART_BASE_DELAY_MS
    this.maxRestartsInWindow = options?.maxRestartsInWindow ?? DEFAULT_MAX_RESTARTS_IN_WINDOW
    this.startupTimeoutMs = options?.startupProgressTimeoutMs ?? ORCAD_SHUTDOWN_DEADLINE_MS * 2
    this.killExitGraceMs = options?.killExitGraceMs ?? ORCAD_SHUTDOWN_DEADLINE_MS
    this.documents = new BackendDocumentPortBroker({
      isDesiredRunning: () => this.desiredRunning,
      onActivity: () => this.idleStop.clear(),
      onDocumentRetired: (id) => {
        this.child?.postMessage({ type: 'retire', document: id })
        this.scheduleIdleStopIfUnused()
      },
      acquireReady: (admittedPurpose) => ({
        ready: admittedPurpose === 'recovery' ? this.ready : this.ensureReady(true),
        child: this.child
      }),
      getCurrentChild: () => this.child,
      getIncarnation: () => this.incarnation,
      listBroadcastTargets:
        this.role === 'runtime'
          ? (options?.listTrustedWindows ?? listTrustedBackendWindows)
          : undefined
    })
    this.connectionTracker = new BackendConnectionStateTracker(
      this.role,
      () => this.desiredRunning,
      (connected, unavailable) => this.documents.notifyConnectionChanged(connected, unavailable)
    )
    app.on('render-process-gone', this.retireRenderer)
    ipcMain.handle(BACKEND_PORT_REQUEST, (event, token: unknown, purpose: unknown = 'demand') =>
      this.documents.handlePortRequest(event, token, purpose)
    )
    if (this.role === 'runtime') {
      void this.ensureReady(false).catch(() => {})
    }
  }

  getConnectionState(): BackendConnectionState {
    return this.connectionTracker.current
  }

  onConnectionStateChanged(listener: (state: BackendConnectionState) => void): () => void {
    return this.connectionTracker.onChange(listener)
  }

  restart(): Promise<void> {
    return this.ensureReady(true)
  }

  automationClient(provider: 'claudeUsage' | 'codexUsage'): AutomationUsageClient {
    return {
      getAutomationRunUsage: async (input) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private usage service returns its typed automation result for this provider method.
        (await this.callControl(`${provider}:getAutomationRunUsage`, input)) as Awaited<
          ReturnType<AutomationUsageClient['getAutomationRunUsage']>
        >
    }
  }

  async callControl(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    this.idleStop.clear()
    this.activeControlCalls += 1
    try {
      const ready = this.ensureReady(true)
      const control = this.control
      await ready
      if (!this.desiredRunning || !control || this.control !== control) {
        throw new Error(backendDisconnectedMessage(this.role))
      }
      return await control.call(method, params, signal)
    } finally {
      this.activeControlCalls -= 1
      this.scheduleIdleStopIfUnused()
    }
  }

  private clearChildState(): void {
    this.child = null
    this.control = null
    this.incarnation = undefined
    this.ready = null
    this.disposeFailedStartup = undefined
  }

  private isUnused(): boolean {
    if (this.role === 'runtime') {
      return false
    }
    return (
      this.child !== null &&
      this.desiredRunning &&
      this.documents.size === 0 &&
      this.activeControlCalls === 0
    )
  }

  private scheduleIdleStopIfUnused(): void {
    if (!this.isUnused()) {
      return
    }
    this.idleStop.schedule(() => {
      if (this.isUnused() && this.child) {
        const { child, control } = this
        this.idleRetired.add(child)
        this.clearChildState()
        terminateBackendChild(child, control)
      }
    })
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.desiredRunning = false
      this.idleStop.clear()
      app.off('render-process-gone', this.retireRenderer)
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
      const child = this.child
      this.connectionTracker.dispose()
      this.documents.retireAll()
      ipcMain.removeHandler(BACKEND_PORT_REQUEST)
      await stopBackendUtilityChild({
        child,
        control: this.control,
        exited: this.exited,
        isCurrentChild: (candidate) => this.child === candidate,
        deadlineMs: ORCAD_SHUTDOWN_DEADLINE_MS + 1_000
      })
    })()
    return this.stopping
  }

  private scheduleRestart(): void {
    const recentFailures = this.failures.recent('backend').length
    const shouldKeepRunning = this.role === 'runtime' || this.documents.size > 0
    if (!this.desiredRunning || !shouldKeepRunning || recentFailures >= this.maxRestartsInWindow) {
      return
    }
    const restartTimer = setTimeout(
      () => {
        if (this.restartTimer === restartTimer) {
          this.restartTimer = undefined
          void this.ensureReady(false).catch(() => {})
        }
      },
      this.restartBaseDelayMs * 2 ** recentFailures
    )
    this.restartTimer = restartTimer
  }

  private async ensureReady(explicit: boolean): Promise<void> {
    if (!this.desiredRunning) {
      throw new Error('Orca is shutting down.')
    }
    if (explicit) {
      this.disposeFailedStartup?.()
    }
    if (this.ready) {
      return this.ready
    }
    if (explicit) {
      this.failures.forget('backend')
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.failures.recent('backend').length >= this.maxRestartsInWindow) {
      throw new Error(backendStartFailedMessage(this.role))
    }
    const currentPhase = this.connectionTracker.current.phase
    if (currentPhase === 'stopped' || currentPhase === 'unavailable') {
      this.connectionTracker.update(
        { connected: false, unavailable: false, phase: 'starting', incarnation: null },
        currentPhase === 'unavailable'
      )
    }
    const spawned = spawnBackendChild({
      role: this.role,
      store: this.store,
      rpcLimits: this.options?.rpcLimits,
      stallTimeoutMs: this.options?.stallTimeoutMs ?? BACKEND_RPC_STALL_TIMEOUT_MS,
      probeTimeoutMs: this.options?.probeTimeoutMs,
      startupTimeoutMs: this.startupTimeoutMs,
      killExitGraceMs: this.killExitGraceMs,
      isCurrentChild: (candidate) => this.child === candidate,
      isDesiredRunning: () => this.desiredRunning,
      isIdleRetired: (candidate) => this.idleRetired.has(candidate),
      onRegisterFailedStartupDisposer: (candidate, ready, dispose) => {
        if (this.child === candidate && this.ready === ready) {
          this.disposeFailedStartup = () => {
            this.clearChildState()
            dispose()
          }
        }
      },
      onReady: (candidate, incarnation) => {
        if (this.child !== candidate) {
          return
        }
        this.incarnation = incarnation
        this.connectionTracker.update(
          { connected: true, unavailable: false, phase: 'ready', incarnation },
          true
        )
      },
      onChildExited: (candidate) => {
        if (this.child !== candidate) {
          return
        }
        this.control?.close()
        this.clearChildState()
        if (this.desiredRunning) {
          this.failures.record('backend')
        }
        const unavailable =
          this.desiredRunning && this.failures.recent('backend').length >= this.maxRestartsInWindow
        const willRestart =
          this.desiredRunning &&
          !unavailable &&
          (this.role === 'runtime' || this.documents.size > 0)
        this.connectionTracker.update(
          computeDisconnectedConnectionState({
            desiredRunning: this.desiredRunning,
            unavailable,
            willRestart
          }),
          true
        )
        this.scheduleRestart()
      }
    })
    this.child = spawned.child
    this.control = spawned.control
    this.ready = spawned.ready
    this.exited = spawned.exited
    return spawned.ready
  }
}
