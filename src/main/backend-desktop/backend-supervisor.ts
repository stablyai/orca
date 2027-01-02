import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { DesktopRuntimeSenderLifecycle } from '../window/desktop-runtime-sender-lifecycle'
import { BACKEND_DOCUMENT_OPEN } from '#shared/backend/backend-service-constants'
import { BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD } from '#shared/backend/backend-runtime-contract'
import { app, ipcMain, type IpcMainEvent, type UtilityProcess, type WebContents } from 'electron'
import type { BackendPortRpc, BackendPortRpcCallOptions } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_PORT_REQUEST,
  BACKEND_STALL_REPORT,
  type AutomationUsageClient,
  type BackendConnectionState,
  type BackendSupervisorRole
} from '#shared/backend/backend-service-contract'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import { ManagedOrcadEventWindow } from '../managed-server/lifecycle/orcad-managed-event-window'
import { ORCAD_SHUTDOWN_DEADLINE_MS } from '../orcad/host-lifecycle/managed-stop/orcad-stop-deadlines'
import {
  backendDocumentRole,
  BackendIdleStopTimer,
  listBackendWindows,
  terminateBackendChild
} from './backend-desktop-capabilities'
import { BackendDocumentPortBroker } from './backend-document-port-broker'
import {
  backendRoleMessages,
  createConnectionStateTracker,
  isBackendUnavailable,
  withoutWslWake,
  type BackendSupervisorOptions
} from './backend-supervisor-state'
import { onAppWindowsChanged } from '../window/app-window-registry'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'

export { captureBackendBootstrap } from './backend-bootstrap'
import { capturedBootstrap } from './backend-bootstrap'
import { spawnBackendChild } from './backend-supervisor-child'

/** In-flight RPC stall timeout; no timer runs while the backend is idle. */
export const BACKEND_RPC_STALL_TIMEOUT_MS = 30_000

export class BackendSupervisor {
  readonly role: BackendSupervisorRole
  private child: UtilityProcess | null = null
  private control: BackendPortRpc | null = null
  private ready: Promise<void> | null = null
  private disposeFailedStartup?: () => boolean
  private desiredRunning = true
  private firstStart = true
  private coreReadyAt?: number
  private startsWithoutReady = 0
  private readonly waitingReads = new Set<(retry: boolean) => void>()
  private stopChild:
    | ((deadlineMs: number, reason: AgentSessionResumeTrigger) => Promise<void>)
    | null = null
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private readonly failures = new ManagedOrcadEventWindow(5 * 60_000, Date.now)
  private incarnation: string | undefined
  private readonly documents: BackendDocumentPortBroker
  private readonly connectionTracker: ReturnType<typeof createConnectionStateTracker>
  private readonly idleStop = new BackendIdleStopTimer()
  private readonly idleRetired = new WeakSet<UtilityProcess>()
  private readonly opened = new Map<string, Promise<string>>()
  readonly rendererSenders = new DesktopRuntimeSenderLifecycle(
    { cleanupForConnection: () => {} },
    (connectionId, senderId) => {
      if (this.opened.delete(connectionId)) {
        const control = this.control
        void this.invokeControl(
          BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
          { connectionId, senderId },
          undefined,
          false
        ).catch(() => control?.close())
      }
    }
  )
  private unsubscribeWindowRegistry?: () => void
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
    private readonly store: UsageWorktreeSource | null,
    private readonly options?: BackendSupervisorOptions
  ) {
    if (!capturedBootstrap) {
      throw new Error('Backend paths were not captured during preflight.')
    }
    this.role = options?.role ?? (isDesktopCoreOwnerBackend() ? 'runtime' : 'usage')
    this.documents = new BackendDocumentPortBroker({
      tracksTerminalWindows: this.role === 'runtime',
      isDesiredRunning: () => this.desiredRunning,
      onActivity: () => this.idleStop.clear(),
      openDocument:
        this.role === 'runtime'
          ? (sender) => this.openDocument(sender.id, this.rendererSenders.connectionIdFor(sender))
          : undefined,
      onDocumentRetired: (id, reason) => {
        this.child?.postMessage({ type: 'retire', document: id, reason })
        this.scheduleIdleStopIfUnused()
      },
      acquireReady: (admittedPurpose) => ({
        ready: this.readyForRequest(admittedPurpose === 'demand'),
        child: this.child
      }),
      getCurrentChild: () => this.child,
      getIncarnation: () => this.incarnation,
      listBroadcastTargets:
        this.role === 'runtime'
          ? (options?.listTrustedWindows ?? (() => listBackendWindows(true)))
          : undefined
    })
    this.connectionTracker = createConnectionStateTracker(
      this.role,
      () => this.desiredRunning,
      (connected, unavailable) => this.documents.notifyConnectionChanged(connected, unavailable),
      this.role === 'runtime'
        ? (options?.listTrustedWindows ?? (() => listBackendWindows(false)))
        : undefined
    )
    app.on('render-process-gone', this.retireRenderer)
    if (this.role === 'runtime') {
      this.unsubscribeWindowRegistry = onAppWindowsChanged((event) => {
        if (event.type === 'unregistered') {
          this.documents.retireContents(event.entry.webContentsId, 'closed')
        }
      })
      ipcMain.on?.(BACKEND_STALL_REPORT, this.onStallReport)
    }
    ipcMain.handle(BACKEND_PORT_REQUEST, (event, token: unknown, purpose: unknown = 'demand') =>
      this.documents.handlePortRequest(event, token, purpose)
    )
    if (this.role === 'runtime') {
      void this.ensureReady(false).catch(() => {})
    }
  }

  getConnectionState = (): BackendConnectionState => this.connectionTracker.current
  onConnectionStateChanged = (listener: (state: BackendConnectionState) => void): (() => void) =>
    this.connectionTracker.onChange(listener)
  // Open and cleanup share FIFO credits. Only the first call or port waits for admission.
  private openDocument(senderId: number, documentId: string): Promise<string> {
    const existing = this.opened.get(documentId)
    if (existing) {
      return existing
    }
    const pending = this.invokeControl(
      BACKEND_DOCUMENT_OPEN,
      { senderId, connectionId: documentId },
      undefined,
      false
    )
      .then(() => documentId)
      .catch((error) => {
        if (this.opened.get(documentId) === pending) {
          this.opened.delete(documentId)
        }
        throw error
      })
    this.opened.set(documentId, pending)
    return pending
  }
  restart = (): Promise<void> => this.ensureReady(true)

  automationClient(provider: 'claudeUsage' | 'codexUsage'): AutomationUsageClient {
    return {
      getAutomationRunUsage: async (input) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private usage service returns its typed automation result for this provider method.
        (await this.callControl(`${provider}:getAutomationRunUsage`, input)) as Awaited<
          ReturnType<AutomationUsageClient['getAutomationRunUsage']>
        >
    }
  }

  readRuntimeControl = async (
    method: string,
    params: unknown,
    signal: AbortSignal,
    options?: BackendPortRpcCallOptions
  ): Promise<unknown> => {
    let attempts = 0
    for (;;) {
      signal.throwIfAborted()
      const control = this.control
      try {
        if (this.ready && !this.incarnation) {
          await waitForPromiseWithSignal(this.ready, signal)
          continue
        }
        // A read can take down every healthy replacement without ever failing startup.
        if (this.incarnation) {
          attempts++
        }
        return await this.callRuntimeControl(method, params, signal, options)
      } catch (error) {
        // Error replies carry a code, even if their text matches a transport failure.
        if (
          !isBackendUnavailable(error) ||
          'code' in error ||
          !this.desiredRunning ||
          attempts >= 3 ||
          this.startsWithoutReady >= 3 ||
          signal.aborted
        ) {
          throw error
        }
        // A stalled port closes before the child exits and its connection state changes.
        if (!this.control || this.control === control) {
          await new Promise<void>((resolve, reject) => {
            const abort = (): void => finish(false)
            const finish = (retry: boolean): void => {
              this.waitingReads.delete(finish)
              signal.removeEventListener('abort', abort)
              if (retry) {
                resolve()
              } else {
                reject(error)
              }
            }
            this.waitingReads.add(finish)
            signal.addEventListener('abort', abort, { once: true })
          })
        }
        params = withoutWslWake(params)
      }
    }
  }

  /** Forwards a runtime call without starting the backend. */
  callRuntimeControl = async (
    method: string,
    params: unknown,
    signal?: AbortSignal,
    options?: BackendPortRpcCallOptions
  ): Promise<unknown> => {
    if (
      params &&
      typeof params === 'object' &&
      'senderId' in params &&
      typeof params.senderId === 'number' &&
      params.senderId > 0
    ) {
      const senderId = params.senderId
      const documentId = this.rendererSenders.currentDocumentId(senderId)
      if (documentId) {
        const control = this.control
        const waitSignal =
          signal && options?.waitSignal
            ? AbortSignal.any([signal, options.waitSignal])
            : (signal ?? options?.waitSignal)
        await waitForPromiseWithSignal(this.openDocument(senderId, documentId), waitSignal)
        if (this.control !== control) {
          throw new Error(backendRoleMessages(this.role).disconnected)
        }
      }
      params = { ...params, documentId }
    }
    return this.invokeControl(method, params, signal, false, options)
  }
  callControl = (method: string, params: unknown, signal?: AbortSignal): Promise<unknown> =>
    this.invokeControl(method, params, signal, true)
  private async invokeControl(
    method: string,
    params: unknown,
    signal: AbortSignal | undefined,
    ensureStart: boolean,
    options?: BackendPortRpcCallOptions
  ): Promise<unknown> {
    this.idleStop.clear()
    this.activeControlCalls += 1
    try {
      const ready = this.readyForRequest(ensureStart)
      const control = this.control
      if (!ready) {
        throw new Error(backendRoleMessages(this.role).disconnected)
      }
      await ready
      if (!this.desiredRunning || !control || this.control !== control) {
        throw new Error(backendRoleMessages(this.role).disconnected)
      }
      return await control.call(method, params, signal, options)
    } finally {
      this.activeControlCalls -= 1
      this.scheduleIdleStopIfUnused()
    }
  }

  private clearChildState(): void {
    this.opened.clear()
    this.child = this.control = this.ready = this.stopChild = null
    this.incarnation = this.disposeFailedStartup = undefined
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

  stop(reason: AgentSessionResumeTrigger = 'quit'): Promise<void> {
    this.stopping ??= (async () => {
      this.desiredRunning = false
      this.waitingReads.forEach((finish) => finish(false))
      this.idleStop.clear()
      app.off('render-process-gone', this.retireRenderer)
      this.unsubscribeWindowRegistry?.()
      this.unsubscribeWindowRegistry = undefined
      this.opened.clear()
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
      const stopChild = this.stopChild
      this.connectionTracker.dispose()
      this.documents.retireAll()
      if (this.role === 'runtime') {
        ipcMain.off?.(BACKEND_STALL_REPORT, this.onStallReport)
      }
      ipcMain.removeHandler(BACKEND_PORT_REQUEST)
      await stopChild?.(ORCAD_SHUTDOWN_DEADLINE_MS + 1_000, reason)
    })()
    return this.stopping
  }

  private readyForRequest(demand: boolean): Promise<void> | null {
    if (demand && this.role === 'usage') {
      return this.ensureReady(true)
    }
    if (demand && !this.desiredRunning) {
      throw new Error('Orca is shutting down.')
    }
    if (demand && !this.ready) {
      throw new Error(backendRoleMessages(this.role).disconnected)
    }
    return this.ready
  }

  private scheduleRestart(recentFailures: number): void {
    const delay = (this.options?.restartBaseDelayMs ?? 250) * 2 ** recentFailures
    this.restartTimer = setTimeout(
      () => {
        this.restartTimer = undefined
        void this.ensureReady(false).catch(() => {})
      },
      this.role === 'runtime' ? Math.min(delay, 10_000) : delay
    )
  }

  private async ensureReady(explicit: boolean): Promise<void> {
    if (!this.desiredRunning || (!this.ready && this.options?.deferRestart?.())) {
      throw new Error('Orca is shutting down.')
    }
    if (explicit && this.disposeFailedStartup && !this.disposeFailedStartup()) {
      throw new Error('Previous Orca backend process is still shutting down. Try again shortly.')
    }
    if (this.ready) {
      return this.ready
    }
    if (explicit) {
      if (this.role === 'usage') {
        this.failures.forget('backend')
      }
      clearTimeout(this.restartTimer)
      this.restartTimer = undefined
    }
    if (
      this.role === 'usage' &&
      this.failures.recent('backend').length >= (this.options?.maxRestartsInWindow ?? 3)
    ) {
      throw new Error(backendRoleMessages(this.role).startFailed)
    }
    let spawned
    try {
      spawned = this.spawnChild()
    } catch (error) {
      if (this.role === 'runtime') {
        this.handleFailure()
      }
      throw error
    }
    this.child = spawned.child
    this.control = spawned.control
    this.ready = spawned.ready
    this.stopChild = spawned.stop
    this.waitingReads.forEach((finish) => finish(true))
    if (
      this.role === 'usage' &&
      ['stopped', 'unavailable'].includes(this.connectionTracker.current.phase)
    ) {
      this.connectionTracker.update(
        { connected: false, unavailable: false, phase: 'starting', incarnation: null },
        false
      )
    }
    return spawned.ready
  }

  private spawnChild() {
    const windowRestoresTerminals = this.role === 'runtime' && this.firstStart
    this.firstStart = false
    return spawnBackendChild({
      windowRestoresTerminals,
      coreReadyAt: this.coreReadyAt,
      role: this.role,
      store: this.store,
      options: this.options,
      stallTimeoutMs: this.options?.stallTimeoutMs ?? BACKEND_RPC_STALL_TIMEOUT_MS,
      startupTimeoutMs: this.options?.startupProgressTimeoutMs ?? ORCAD_SHUTDOWN_DEADLINE_MS * 2,
      killExitGraceMs: this.options?.killExitGraceMs ?? ORCAD_SHUTDOWN_DEADLINE_MS,
      isCurrent: (candidate) => this.child === candidate,
      isDesiredRunning: () => this.desiredRunning,
      isIdleRetired: (candidate) => this.idleRetired.has(candidate),
      onDisposer: (candidate, ready, dispose) => {
        if (this.child === candidate && this.ready === ready) {
          this.disposeFailedStartup = () => (dispose() ? (this.clearChildState(), true) : false)
        }
      },
      onReady: (candidate, incarnation) => {
        if (this.child === candidate) {
          if (this.role === 'runtime') {
            this.coreReadyAt ??= Date.now()
          }
          this.startsWithoutReady = 0
          this.incarnation = incarnation
          this.connectionTracker.update(
            { connected: true, unavailable: false, phase: 'ready', incarnation },
            true
          )
        }
      },
      onExited: (candidate) => this.handleChildExit(candidate)
    })
  }

  private handleChildExit(candidate: UtilityProcess): void {
    if (this.child !== candidate) {
      return
    }
    const wasReady = this.incarnation !== undefined
    this.control?.close()
    this.clearChildState()
    this.handleFailure(wasReady)
  }

  private handleFailure(wasReady = false): void {
    if (!this.desiredRunning) {
      return
    }
    if (this.role === 'runtime' && !wasReady && ++this.startsWithoutReady === 3) {
      this.waitingReads.forEach((finish) => finish(false))
    }
    this.failures.record('backend')
    const count = this.failures.recent('backend').length
    const unavailable =
      count >= (this.options?.maxRestartsInWindow ?? 3) ||
      (this.role === 'runtime' && this.connectionTracker.current.unavailable)
    const retry = this.role === 'runtime' || (!unavailable && this.documents.size > 0)
    if (retry) {
      this.scheduleRestart(count)
    }
    const phase = unavailable ? 'unavailable' : retry ? 'reconnecting' : 'stopped'
    this.connectionTracker.update({ connected: false, unavailable, phase, incarnation: null }, true)
  }
}
