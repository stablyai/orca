import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  detachSharedRustPtyHostClient,
  getActiveRustPtyHostClient,
  isDetachedRustPtyHostOwnedByAnotherDaemon
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import type { ImportHandoverStateRequest } from '../protocol/daemon-handover-protocol'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import {
  abortTerminalHostHandover,
  canImportTerminalHostHandover,
  detachTerminalHostSessionsForHandover,
  exportTerminalHostHandover,
  importTerminalHostHandover
} from '../terminal-host/terminal-host-handover'
import { releaseHostProcessKillOnCloseJob } from '../../windows/windows-pty-job'
import {
  HandoverImportReceiptCache,
  type DaemonHandoverContext,
  type ImportHandoverReply
} from './daemon-handover-receipt-cache'
import { isSoleConnectedDaemonClient } from './daemon-shutdown-requests'

export type { DaemonHandoverContext }

const EXPORT_ABANDON_TIMEOUT_MS = 30_000
const MAX_POST_EVICTION_ABORT_RETRIES = 10

export class DaemonHandoverController {
  private preparingExport = false
  private exportGeneration = 0
  private retired = false
  private inFlightImports = 0
  private postEvictionAbortRetries = 0
  private exportedRustClient: RustPtyHostClient | null = null
  private exportingClientId: string | null = null
  private exportingCtx: DaemonHandoverContext | null = null
  private exportAbandonTimer: ReturnType<typeof setTimeout> | null = null
  private readonly importReceipts = new HandoverImportReceiptCache()

  constructor(private readonly stopHostTerminals: () => void) {}

  get isExporting(): boolean {
    return this.exportingCtx !== null || this.preparingExport
  }

  get isRetired(): boolean {
    return this.retired
  }

  get busy(): boolean {
    return this.isExporting || this.inFlightImports > 0
  }

  answer(
    request: DaemonRequest,
    clientId: string,
    ctx: DaemonHandoverContext
  ): Promise<unknown> | null {
    if (request.type === 'canImportHandover') {
      const reason =
        this.isExporting || this.retired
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
      return this.busy ? Promise.resolve({ retiring: false }) : null
    }
    return null
  }

  onClientDisconnected(clientId: string): void {
    if (!this.retired && this.exportingClientId === clientId) {
      void this.abortAbandonedExport('client_disconnected')
    }
  }

  private clearExportLease(): void {
    clearTimeout(this.exportAbandonTimer ?? undefined)
    this.exportAbandonTimer = null
    this.exportingClientId = null
    this.exportingCtx = null
    this.postEvictionAbortRetries = 0
  }

  private resetExportState(): void {
    this.exportedRustClient = null
    this.clearExportLease()
  }

  private armExportLease(timeoutMs = EXPORT_ABANDON_TIMEOUT_MS): void {
    clearTimeout(this.exportAbandonTimer ?? undefined)
    this.exportAbandonTimer = setTimeout(() => {
      void this.abortAbandonedExport('lease_timeout')
    }, timeoutMs)
    this.exportAbandonTimer.unref?.()
  }

  private async abortAbandonedExport(reason: string): Promise<void> {
    if (this.retired || !this.exportingCtx) {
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
    if (this.inFlightImports > 0) {
      return { ok: false, reason: 'handover_import_in_progress' }
    }
    const decline =
      this.isExporting || this.retired
        ? 'handover_already_in_progress'
        : ctx.admission().inFlight > 0
          ? 'spawns_in_flight'
          : !ctx.relays().idle()
            ? 'provider_relays_active'
            : !isSoleConnectedDaemonClient(ctx.connections(), clientId)
              ? 'other_clients_connected'
              : null
    if (decline) {
      return { ok: false, reason: decline }
    }
    const generation = ++this.exportGeneration
    this.preparingExport = true
    this.exportingClientId = clientId
    this.exportingCtx = ctx
    this.exportedRustClient = getActiveRustPtyHostClient()
    try {
      const result = await exportTerminalHostHandover(ctx.hostHandover(), dirname(ctx.tokenPath()))
      if (!this.exportingCtx || this.retired || generation !== this.exportGeneration) {
        if (result.ok) {
          await rm(result.bundlePath, { force: true }).catch(() => {})
        }
        return { ok: false, reason: 'handover_aborted' }
      }
      if (!result.ok) {
        this.resetExportState()
      } else {
        this.armExportLease()
        ctx.log().log('handover-exported', { count: result.exportedCount })
      }
      return result
    } catch (error) {
      await this.abortAbandonedExport('export_failed')
      throw error
    } finally {
      this.preparingExport = false
      ctx.lifecycle().reevaluateIdleShutdown()
    }
  }

  private async abortState(
    ctx: DaemonHandoverContext,
    abandonedReason?: string
  ): Promise<{ ok: true }> {
    if (!this.exportingCtx || this.retired) {
      return { ok: true }
    }
    const generation = this.exportGeneration
    const current = () =>
      this.exportingCtx !== null && !this.retired && generation === this.exportGeneration
    if (this.exportedRustClient?.isClosed) {
      const claimed = await isDetachedRustPtyHostOwnedByAnotherDaemon().catch(() => false)
      if (!current()) {
        return { ok: true }
      }
      if (claimed) {
        this.clearExportLease()
        await this.retireAfterCommit('abort-after-commit', ctx, (serverClose) =>
          ctx.lifecycle().finishRpcShutdownWithoutReply(serverClose)
        )
        ctx
          .log()
          .log('handover-retired-after-commit', abandonedReason ? { abandonedReason } : undefined)
        return { ok: true }
      }
      // Controller was evicted by an importing daemon that may not have committed ownership yet; re-check boundedly.
      if (this.postEvictionAbortRetries < MAX_POST_EVICTION_ABORT_RETRIES) {
        this.postEvictionAbortRetries += 1
        this.armExportLease(2_000)
        return { ok: true }
      }
    }
    try {
      await abortTerminalHostHandover()
    } catch (error) {
      if (current()) {
        this.armExportLease()
      }
      throw error
    }
    if (!current()) {
      return { ok: true }
    }
    this.resetExportState()
    ctx.lifecycle().reevaluateIdleShutdown()
    ctx.log().log('handover-aborted', abandonedReason ? { abandonedReason } : undefined)
    return { ok: true }
  }

  private importState(
    payload: ImportHandoverStateRequest['payload'],
    ctx: DaemonHandoverContext
  ): Promise<ImportHandoverReply> {
    const existing = this.importReceipts.get(payload.bundlePath)
    if (existing) {
      return existing
    }
    if (this.isExporting || this.retired) {
      return Promise.reject(new Error('Handover export or retirement in progress'))
    }
    if (this.inFlightImports > 0) {
      return Promise.reject(new Error('Handover import already in progress'))
    }
    this.inFlightImports += 1
    return this.importReceipts.track(payload.bundlePath, async () => {
      try {
        const result = await importTerminalHostHandover(ctx.hostHandover(), {
          bundlePath: payload.bundlePath,
          rustHostEndpoint: payload.rustHostEndpoint,
          expectedBundleDir: dirname(ctx.tokenPath())
        })
        ctx.log().log('handover-imported', {
          count: result.importedCount,
          ...(result.failedCount > 0 ? { failedCount: result.failedCount } : {})
        })
        return { ok: true as const, ...result }
      } finally {
        this.inFlightImports -= 1
        ctx.lifecycle().reevaluateIdleShutdown()
      }
    })
  }

  private async completeRetirement(
    clientId: string,
    requestId: string,
    ctx: DaemonHandoverContext
  ): Promise<{ retiring: true }> {
    this.clearExportLease()
    ctx.log().log('handover-retirement-begin')
    const controlSocket = ctx.connections().get(clientId)?.controlSocket
    await this.retireAfterCommit('complete-retirement', ctx, (serverClose) => {
      if (controlSocket) {
        ctx.lifecycle().deferRpcShutdownUntilReply(clientId, requestId, controlSocket, serverClose)
      } else {
        ctx.lifecycle().finishRpcShutdownWithoutReply(serverClose)
      }
    })
    return { retiring: true }
  }

  private async retireAfterCommit(
    phase: 'complete-retirement' | 'abort-after-commit',
    ctx: DaemonHandoverContext,
    finishExit: (serverClose: Promise<void>) => void
  ): Promise<void> {
    this.retired = true
    // Release Windows KILL_ON_JOB_CLOSE before arming shutdown deadline or awaiting detach so a stall/throw never kills adopted PTYs.
    if (!releaseHostProcessKillOnCloseJob()) {
      ctx.lifecycle().protectAdoptedHost(this.exportedRustClient?.hostPid ?? null)
      ctx.log().log('handover-windows-job-release-failed', { phase })
    }
    const serverClose = ctx.lifecycle().beginOrdinaryShutdownFence()
    // Unlink owned PID/token immediately so staged rebind does not hit EEXIST on Attempt 1.
    ctx.lifecycle().unlinkOwnedArtifacts()
    this.stopHostTerminals()
    detachTerminalHostSessionsForHandover(ctx.hostHandover())
    const exportedClient = this.exportedRustClient
    this.exportedRustClient = null
    if (exportedClient && getActiveRustPtyHostClient() === exportedClient) {
      await detachSharedRustPtyHostClient().catch(() => {})
    }
    finishExit(serverClose)
  }

  private rebind(
    payload: { socketPath: string; tokenPath: string; pidPath?: string },
    ctx: DaemonHandoverContext
  ): Promise<{ rebound: true }> {
    if (this.inFlightImports > 0) {
      return Promise.reject(new Error('Handover import still in progress'))
    }
    return ctx.rebindEndpoint(payload).then(() => {
      ctx.log().log('handover-endpoint-rebound', { socketPath: payload.socketPath })
      return { rebound: true as const }
    })
  }
}
