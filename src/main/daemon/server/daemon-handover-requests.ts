import { dirname } from 'node:path'
import {
  detachSharedRustPtyHostClient,
  getActiveRustPtyHostClient,
  isDetachedRustPtyHostOwnedByAnotherDaemon
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import {
  abortTerminalHostHandover,
  canImportTerminalHostHandover,
  detachTerminalHostSessionsForHandover,
  exportTerminalHostHandover,
  importTerminalHostHandover,
  type TerminalHostHandoverAccess
} from '../terminal-host/terminal-host-handover'
import { releaseHostProcessKillOnCloseJob } from '../../windows/windows-pty-job'
import type { DaemonClientConnections } from './daemon-client-connections'
import type { DaemonServerLifecycle } from './daemon-server-lifecycle'
import type { DaemonTerminalAdmission } from './daemon-terminal-admission'

export type DaemonHandoverContext = {
  hostHandover: () => TerminalHostHandoverAccess
  connections: () => DaemonClientConnections
  admission: () => DaemonTerminalAdmission
  relays: () => ProviderRelayHost
  lifecycle: () => DaemonServerLifecycle
  log: () => DaemonFileLog
  tokenPath: () => string
  rebindEndpoint: (params: {
    socketPath: string
    tokenPath: string
    pidPath?: string
  }) => Promise<void>
}

const EXPORT_ABANDON_TIMEOUT_MS = 30_000
const MAX_POST_EVICTION_ABORT_RETRIES = 10

export class DaemonHandoverController {
  private exporting = false
  private retired = false
  private inFlightImports = 0
  private postEvictionAbortRetries = 0
  private exportedRustClient: RustPtyHostClient | null = null
  private exportingClientId: string | null = null
  private exportingCtx: DaemonHandoverContext | null = null
  private exportAbandonTimer: ReturnType<typeof setTimeout> | null = null

  get isExporting(): boolean {
    return this.exporting
  }

  get isRetired(): boolean {
    return this.retired
  }

  get hasInFlightImport(): boolean {
    return this.inFlightImports > 0
  }

  answer(
    request: DaemonRequest,
    clientId: string,
    ctx: DaemonHandoverContext
  ): Promise<unknown> | null {
    if (request.type === 'canImportHandover') {
      const reason =
        this.exporting || this.retired
          ? ('handover_export_in_progress' as const)
          : this.inFlightImports > 0
            ? ('handover_import_in_progress' as const)
            : ctx.admission().inFlight > 0
              ? ('spawns_in_flight' as const)
              : null
      return Promise.resolve(
        reason ? { ok: false as const, reason } : canImportTerminalHostHandover(ctx.hostHandover())
      )
    }
    if (request.type === 'exportHandoverState') {
      return this.exportState(clientId, ctx)
    }
    if (request.type === 'abortHandoverState') {
      return this.abortState(ctx)
    }
    if (request.type === 'importHandoverState') {
      return this.importState(request.payload, ctx)
    }
    if (request.type === 'completeHandoverRetirement') {
      return this.completeRetirement(clientId, request.id, ctx)
    }
    if (request.type === 'rebindEndpoint') {
      return this.rebind(request.payload, ctx)
    }
    if (request.type === 'shutdownIfIdle') {
      return this.exporting || this.inFlightImports > 0
        ? Promise.resolve({ retiring: false })
        : null
    }
    return null
  }

  onClientDisconnected(clientId: string): void {
    if (!this.retired && this.exporting && this.exportingClientId === clientId) {
      void this.abortAbandonedExport('client_disconnected')
    }
  }

  private clearExportLease(): void {
    if (this.exportAbandonTimer) {
      clearTimeout(this.exportAbandonTimer)
      this.exportAbandonTimer = null
    }
    this.exportingClientId = null
    this.exportingCtx = null
    this.postEvictionAbortRetries = 0
  }

  private armExportLease(
    clientId: string,
    ctx: DaemonHandoverContext,
    timeoutMs = EXPORT_ABANDON_TIMEOUT_MS
  ): void {
    if (this.exportAbandonTimer) {
      clearTimeout(this.exportAbandonTimer)
    }
    this.exportingClientId = clientId
    this.exportingCtx = ctx
    this.exportAbandonTimer = setTimeout(() => {
      void this.abortAbandonedExport('lease_timeout')
    }, timeoutMs)
    this.exportAbandonTimer.unref?.()
  }

  private async abortAbandonedExport(reason: string): Promise<void> {
    if (this.retired || !this.exporting || !this.exportingCtx) {
      return
    }
    const ctx = this.exportingCtx
    try {
      await this.abortState(ctx, reason)
    } catch (error) {
      ctx.log().log('handover-abort-failed', {
        reason,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private async exportState(clientId: string, ctx: DaemonHandoverContext): Promise<unknown> {
    if (this.exporting) {
      return { ok: false, reason: 'handover_already_in_progress' }
    }
    if (ctx.admission().inFlight > 0) {
      return { ok: false, reason: 'spawns_in_flight' }
    }
    if (!ctx.relays().idle()) {
      return { ok: false, reason: 'provider_relays_active' }
    }
    this.exporting = true
    this.exportingClientId = clientId
    this.exportingCtx = ctx
    this.exportedRustClient = getActiveRustPtyHostClient()
    try {
      const result = await exportTerminalHostHandover(ctx.hostHandover(), dirname(ctx.tokenPath()))
      if (!result.ok) {
        this.exporting = false
        this.exportingClientId = null
        this.exportingCtx = null
        this.exportedRustClient = null
      } else {
        this.armExportLease(clientId, ctx)
        ctx.log().log('handover-exported', { count: result.exportedCount })
      }
      return result
    } catch (error) {
      this.exporting = false
      this.exportingClientId = null
      this.exportingCtx = null
      this.exportedRustClient = null
      this.clearExportLease()
      throw error
    }
  }

  private async abortState(
    ctx: DaemonHandoverContext,
    abandonedReason?: string
  ): Promise<{ ok: true }> {
    const clientId = this.exportingClientId
    if (this.exportedRustClient?.isClosed) {
      if (await isDetachedRustPtyHostOwnedByAnotherDaemon()) {
        this.retired = true
        this.clearExportLease()
        this.exporting = false
        this.exportedRustClient = null
        const jobReleased = releaseHostProcessKillOnCloseJob()
        const serverClose = ctx.lifecycle().beginOrdinaryShutdownFence()
        detachTerminalHostSessionsForHandover(ctx.hostHandover())
        await detachSharedRustPtyHostClient().catch(() => {})
        this.finishRetirementOrPark('abort-after-commit', jobReleased, serverClose, ctx, () =>
          ctx.lifecycle().finishRpcShutdownWithoutReply(serverClose)
        )
        ctx
          .log()
          .log('handover-retired-after-commit', abandonedReason ? { abandonedReason } : undefined)
        return { ok: true }
      }
      // Controller was evicted by an importing daemon that may not have committed ownership yet; re-check boundedly.
      const canRetry =
        this.exporting &&
        !this.retired &&
        clientId &&
        this.postEvictionAbortRetries < MAX_POST_EVICTION_ABORT_RETRIES
      if (canRetry) {
        this.postEvictionAbortRetries += 1
        this.armExportLease(clientId, ctx, 2_000)
        return { ok: true }
      }
    }
    try {
      await abortTerminalHostHandover()
    } catch (error) {
      if (this.exporting && !this.retired && clientId) {
        this.armExportLease(clientId, ctx)
      }
      throw error
    }
    this.clearExportLease()
    this.exporting = false
    this.exportedRustClient = null
    ctx.lifecycle().reevaluateIdleShutdown()
    ctx.log().log('handover-aborted', abandonedReason ? { abandonedReason } : undefined)
    return { ok: true }
  }

  private async importState(
    payload: {
      bundlePath: string
      rustHostEndpoint: { socketPath: string; tokenPath: string; pidPath: string }
    },
    ctx: DaemonHandoverContext
  ): Promise<{ ok: true; importedCount: number }> {
    if (this.exporting || this.retired) {
      throw new Error('Handover export or retirement in progress')
    }
    if (this.inFlightImports > 0) {
      throw new Error('Handover import already in progress')
    }
    this.inFlightImports += 1
    try {
      const result = await importTerminalHostHandover(ctx.hostHandover(), {
        bundlePath: payload.bundlePath,
        rustHostEndpoint: payload.rustHostEndpoint,
        expectedBundleDir: dirname(ctx.tokenPath())
      })
      ctx.log().log('handover-imported', { count: result.importedCount })
      return { ok: true, importedCount: result.importedCount }
    } finally {
      this.inFlightImports -= 1
      ctx.lifecycle().reevaluateIdleShutdown()
    }
  }

  private async completeRetirement(
    clientId: string,
    requestId: string,
    ctx: DaemonHandoverContext
  ): Promise<{ retiring: true }> {
    this.retired = true
    this.clearExportLease()
    ctx.log().log('handover-retirement-begin')
    // Release Windows KILL_ON_JOB_CLOSE before arming shutdown deadline or awaiting detach so a stall/throw never kills adopted PTYs.
    const jobReleased = releaseHostProcessKillOnCloseJob()
    const serverClose = ctx.lifecycle().beginOrdinaryShutdownFence()
    detachTerminalHostSessionsForHandover(ctx.hostHandover())
    const exportedClient = this.exportedRustClient
    this.exportedRustClient = null
    if (!exportedClient || getActiveRustPtyHostClient() === exportedClient) {
      await detachSharedRustPtyHostClient().catch(() => {})
    }
    const controlSocket = ctx.connections().get(clientId)?.controlSocket
    this.finishRetirementOrPark('complete-retirement', jobReleased, serverClose, ctx, () => {
      if (controlSocket) {
        ctx.lifecycle().deferRpcShutdownUntilReply(clientId, requestId, controlSocket, serverClose)
      } else {
        ctx.lifecycle().finishRpcShutdownWithoutReply(serverClose)
      }
    })
    return { retiring: true }
  }

  private finishRetirementOrPark(
    phase: 'complete-retirement' | 'abort-after-commit',
    jobReleased: boolean,
    serverClose: Promise<void>,
    ctx: DaemonHandoverContext,
    finishExit: () => void
  ): void {
    // Never exit while Windows KILL_ON_JOB_CLOSE is still held, or OS handle close will kill adopted terminals.
    if (!jobReleased) {
      ctx.log().log('handover-windows-job-release-failed', { phase })
      ctx.lifecycle().parkAfterFailedJobRelease(serverClose)
      return
    }
    finishExit()
  }

  private rebind(
    payload: { socketPath: string; tokenPath: string; pidPath?: string },
    ctx: DaemonHandoverContext
  ): Promise<{ rebound: true }> {
    return ctx.rebindEndpoint(payload).then(() => {
      ctx.log().log('handover-endpoint-rebound', { socketPath: payload.socketPath })
      return { rebound: true as const }
    })
  }
}
