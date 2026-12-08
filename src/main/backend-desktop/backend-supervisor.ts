import { app, ipcMain, type IpcMainEvent, type UtilityProcess, type WebContents } from 'electron'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_PORT_REQUEST,
  BACKEND_STALL_REPORT,
  type AutomationUsageClient,
  type BackendConnectionState,
  type BackendSupervisorRole
} from '../../shared/backend/backend-service-contract'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { ManagedOrcadEventWindow } from '../managed-server/lifecycle/orcad-managed-event-window'
import { ORCAD_SHUTDOWN_DEADLINE_MS } from '../orcad/host-lifecycle/managed-stop/orcad-stop-deadlines'
import {
  backendDocumentRole,
  BackendIdleStopTimer,
  listAllBackendWindowContents,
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
  resolveSupervisorTimings,
  type BackendSupervisorOptions
} from './backend-supervisor-state'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'

export { captureBackendBootstrap } from './backend-bootstrap'
export type { BackendSupervisorOptions } from './backend-supervisor-state'
import { capturedBootstrap } from './backend-bootstrap'

/** In-flight RPC stall timeout; no timer runs while the backend is idle. */
export const BACKEND_RPC_STALL_TIMEOUT_MS = 30_000

export class BackendSupervisor {
  readonly role: BackendSupervisorRole
  private child: UtilityProcess | null = null
  private control: BackendPortRpc | null = null
  private ready: Promise<void> | null = null
  private disposeFailedStartup?: () => boolean
  private desiredRunning = true
  private exited: Promise<void> = Promise.resolve()
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private readonly failures = new ManagedOrcadEventWindow(10 * 60_000, Date.now)
  private incarnation: string | undefined
  private readonly documents: BackendDocumentPortBroker
  private readonly connectionTracker: BackendConnectionStateTracker
  private readonly idleStop = new BackendIdleStopTimer()
  private readonly idleRetired = new WeakSet<UtilityProcess>()
  private readonly timings: ReturnType<typeof resolveSupervisorTimings>
  private activeControlCalls = 0
  private stopping?: Promise<void>

  private readonly retireRenderer = (_event: unknown, contents: WebContents): void =>
    this.documents.retireContents(contents.id)

  private readonly onStallReport = (event: IpcMainEvent): void => {
    if (this.desiredRunning && backendDocumentRole(event.sender) !== null) {
      this.control?.probeLiveness()
    }
  }

  constructor(
    private readonly store: UsageWorktreeSource,
    private readonly options?: BackendSupervisorOptions
  ) {
    if (!capturedBootstrap) {
      throw new Error('Backend paths were not captured during preflight.')
    }
    this.role = options?.role ?? (ORCA_DESKTOP_CORE_OWNER_IS_BACKEND ? 'runtime' : 'usage')
    this.timings = resolveSupervisorTimings(
      options,
      ORCAD_SHUTDOWN_DEADLINE_MS * 2,
      ORCAD_SHUTDOWN_DEADLINE_MS
    )
    const trustedWindows =
      this.role === 'runtime'
        ? (options?.listTrustedWindows ?? listTrustedBackendWindows)
        : undefined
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
      listBroadcastTargets: trustedWindows
    })
    this.connectionTracker = new BackendConnectionStateTracker(
      this.role,
      () => this.desiredRunning,
      (connected, unavailable) => this.documents.notifyConnectionChanged(connected, unavailable),
      this.role === 'runtime'
        ? (options?.listTrustedWindows ?? listAllBackendWindowContents)
        : undefined
    )
    app.on('render-process-gone', this.retireRenderer)
    ipcMain.on?.(BACKEND_STALL_REPORT, this.onStallReport)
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
    return (
      this.role !== 'runtime' &&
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
      ipcMain.off?.(BACKEND_STALL_REPORT, this.onStallReport)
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
    if (
      !this.desiredRunning ||
      !shouldKeepRunning ||
      recentFailures >= this.timings.maxRestartsInWindow
    ) {
      return
    }
    const timer = setTimeout(
      () => {
        if (this.restartTimer === timer) {
          this.restartTimer = undefined
          void this.ensureReady(false).catch(() => {})
        }
      },
      this.timings.restartBaseDelayMs * 2 ** recentFailures
    )
    this.restartTimer = timer
  }

  private async ensureReady(explicit: boolean): Promise<void> {
    if (!this.desiredRunning) {
      throw new Error('Orca is shutting down.')
    }
    if (explicit && this.disposeFailedStartup && !this.disposeFailedStartup()) {
      throw new Error('Previous Orca backend process is still shutting down. Try again shortly.')
    }
    if (this.ready) {
      return this.ready
    }
    if (explicit) {
      this.failures.forget('backend')
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (this.failures.recent('backend').length >= this.timings.maxRestartsInWindow) {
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
      startupTimeoutMs: this.timings.startupTimeoutMs,
      killExitGraceMs: this.timings.killExitGraceMs,
      killConfirmMs: this.options?.killConfirmMs,
      isProcessAlive: this.options?.isProcessAlive,
      forceKillPid: this.options?.forceKillPid,
      isCurrentChild: (candidate) => this.child === candidate,
      isDesiredRunning: () => this.desiredRunning,
      isIdleRetired: (candidate) => this.idleRetired.has(candidate),
      onRegisterFailedStartupDisposer: (candidate, ready, dispose) => {
        if (this.child === candidate && this.ready === ready) {
          this.disposeFailedStartup = () => (dispose() ? (this.clearChildState(), true) : false)
        }
      },
      onReady: (candidate, incarnation) => {
        if (this.child === candidate) {
          this.incarnation = incarnation
          this.connectionTracker.update(
            { connected: true, unavailable: false, phase: 'ready', incarnation },
            true
          )
        }
      },
      onChildExited: (candidate) => this.handleChildExit(candidate)
    })
    this.child = spawned.child
    this.control = spawned.control
    this.ready = spawned.ready
    this.exited = spawned.exited
    return spawned.ready
  }

  private handleChildExit(candidate: UtilityProcess): void {
    if (this.child !== candidate) {
      return
    }
    this.control?.close()
    this.clearChildState()
    if (this.desiredRunning) {
      this.failures.record('backend')
    }
    const unavailable =
      this.desiredRunning &&
      this.failures.recent('backend').length >= this.timings.maxRestartsInWindow
    const willRestart =
      this.desiredRunning && !unavailable && (this.role === 'runtime' || this.documents.size > 0)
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
}
