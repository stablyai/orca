import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { HostTerminalLedger } from '../admission/host-terminal-ledger'
import {
  detachSharedRustPtyHostClient,
  getActiveRustPtyHostClient,
  isDetachedRustPtyHostOwnedByAnotherDaemon,
  shutdownSharedRustPtyHostClient,
  takeBackSharedRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { DaemonConnectionError } from '../protocol/daemon-connection-error'
import type {
  ImportHandoverStateRequest,
  RebindEndpointRequest,
  RebindEndpointResult
} from '../protocol/daemon-handover-protocol'
import { CHATS_ASIDE_ADDRESS_COUNT } from '../protocol/daemon-protocol-version'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import {
  abortTerminalHostHandover,
  canImportTerminalHostHandover,
  exportTerminalHostHandover,
  importTerminalHostHandover,
  removeExportedBundle
} from '../terminal-host/terminal-host-handover'
import { DaemonHandoverRetirement } from './daemon-server-disposal'
import { holdSelfKillForHandover } from '../launch/daemon-process-exit'
import {
  HandoverImportReceiptCache,
  type DaemonHandoverContext as Context,
  type ImportHandoverReply
} from './daemon-handover-receipt-cache'
import { isSoleConnectedDaemonClient } from './daemon-shutdown-requests'
import { errorMessage } from '#shared/errors/error-message'

export type DaemonHandoverContext = Context & {
  stopHostTerminals: () => void
  notifyRetainedForChats?: () => void
}

const EXPORT_ABANDON_TIMEOUT_MS = 30_000
// Early tries, so a respawned daemon does not find the host free first.
const POST_EVICTION_RETRY_MS = [50, 100, 250, 500, 1_000]
/** Under the caller's 3 s limit: terminals that come back within it never miss the app's first input. */
const ABORT_REPLY_WAIT_MS = 1_500
const POST_EVICTION_WAIT_MS = 18_000

export class DaemonHandoverController {
  private preparingExport = false
  private readonly retirement = new DaemonHandoverRetirement()
  private inFlightImports = 0
  private postEvictionAbortRetries = 0
  private postEvictionWaitMs = 0
  private lease: {
    clientId: string
    ctx: DaemonHandoverContext
    client: RustPtyHostClient | null
    allowActiveRelays: boolean
    bundlePath?: string
    takeBack?: Promise<boolean>
    cleanup?: Promise<void>
  } | null = null
  private exportAbandonTimer: ReturnType<typeof setTimeout> | null = null
  private readonly importReceipts = new HandoverImportReceiptCache()

  /** Lower than the daemon's own version while it has moved aside for a successor. */
  private servingVersion: number
  /** One at a time: a move that outlives its caller's timeout must settle before the move back starts. */
  private lastRebind: Promise<unknown> = Promise.resolve()
  private movingAside = false

  constructor(private readonly protocolVersion: number) {
    this.servingVersion = protocolVersion
  }

  get acceptsNewWork(): boolean {
    // A successful rollback closes the claim window before bundle cleanup finishes.
    return (
      !this.retired &&
      !this.movingAside &&
      !this.preparingExport &&
      (!this.lease || !!this.lease.cleanup)
    )
  }

  get isDrainingForRelays(): boolean {
    return this.retirement.state === 'draining'
  }

  private get retired(): boolean {
    return this.retirement.state !== 'open'
  }

  private get isExporting(): boolean {
    return this.lease !== null || this.preparingExport
  }

  get isRetired(): boolean {
    return this.retirement.state === 'retired'
  }

  /** A successor claimed the host and neither daemon has settled who keeps it. */
  get awaitsTakeBack(): boolean {
    return !this.retired && this.lease?.client?.isClosed === true
  }

  get busy(): boolean {
    return this.isExporting || this.inFlightImports > 0
  }

  answer(request: DaemonRequest, clientId: string, ctx: DaemonHandoverContext) {
    // Like attach, a launch change must not be acknowledged after its snapshot is sealed.
    if (request.type === 'setLaunchNote' && !this.acceptsNewWork) {
      return Promise.reject(new DaemonConnectionError('daemon_unavailable'))
    }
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
      return this.exportState(clientId, ctx, request.payload?.targetProtocolVersion)
    }
    if (request.type === 'abortHandoverState') {
      return this.abortState(ctx).then(async (result) => {
        const deadlineMs = performance.now() + ABORT_REPLY_WAIT_MS
        while (this.awaitsTakeBack && performance.now() < deadlineMs) {
          await delay(25)
        }
        return result
      })
    }
    if (request.type === 'importHandoverState') {
      return this.importState(request.payload, ctx)
    }
    if (request.type === 'completeHandoverRetirement') {
      return this.retirement.commit(this.takeSource(), ctx, { clientId, requestId: request.id })
    }
    if (request.type === 'rebindEndpoint') {
      return this.rebind(request.payload, clientId, ctx)
    }
    if (request.type === 'ptySpawnHealth' && this.awaitsTakeBack) {
      // A spawn here would take the terminal host's only connection from the daemon that needs it.
      return Promise.resolve({ healthy: true as const, coverage: 'handshake' as const })
    }
    if (request.type === 'shutdownIfIdle') {
      return this.busy ? Promise.resolve({ retiring: false }) : null
    }
    return null
  }

  onClientDisconnected(clientId: string): void {
    if (!this.retired && this.lease?.clientId === clientId) {
      void this.abortAbandonedExport('client_disconnected')
    }
  }

  private clearExportLease(): void {
    clearTimeout(this.exportAbandonTimer ?? undefined)
    this.exportAbandonTimer = null
    this.lease = null
    this.postEvictionAbortRetries = 0
    this.postEvictionWaitMs = 0
  }

  private resetExportState(): void {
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
    if (this.retired || !this.lease) {
      return
    }
    const { ctx } = this.lease
    try {
      await this.abortState(ctx, reason)
    } catch (error) {
      ctx.log().log('handover-abort-failed', {
        reason,
        error: errorMessage(error)
      })
    }
  }

  private async exportState(
    clientId: string,
    ctx: DaemonHandoverContext,
    target = 0
  ): Promise<unknown> {
    const allowActiveRelays = Number.isSafeInteger(target) && target > this.servingVersion
    const decline =
      this.inFlightImports > 0
        ? 'handover_import_in_progress'
        : this.isExporting || this.retired
          ? 'handover_already_in_progress'
          : ctx.admission().inFlight > 0
            ? 'spawns_in_flight'
            : !allowActiveRelays && !ctx.relays().idle()
              ? 'provider_relays_active'
              : !isSoleConnectedDaemonClient(ctx.connections(), clientId)
                ? 'other_clients_connected'
                : null
    if (decline) {
      ctx.log().log('handover-declined', { reason: decline })
      return { ok: false, reason: decline }
    }
    const lease = { clientId, ctx, allowActiveRelays, client: getActiveRustPtyHostClient() }
    this.preparingExport = true
    this.lease = lease
    // Never released: a retiring daemon must not end terminals its successor already runs.
    holdSelfKillForHandover()
    try {
      const result = await exportTerminalHostHandover(
        ctx.hostHandover(),
        dirname(ctx.tokenPath()),
        !ctx.relays().idle()
      )
      if (this.lease !== lease) {
        if (result.ok) {
          await removeExportedBundle(result.bundlePath)
        }
        return { ok: false, reason: 'handover_aborted' }
      }
      if (!result.ok) {
        ctx.log().log('handover-declined', { reason: result.reason })
        this.resetExportState()
      } else {
        HostTerminalLedger.setHandover(ctx.hostHandover().ledgerDir, result.handoverId)
        this.lease.bundlePath = result.bundlePath
        this.armExportLease()
        ctx.log().log('handover-exported', { count: result.exportedCount })
      }
      return result
    } catch (error) {
      if (this.lease === lease) {
        await this.abortAbandonedExport('export_failed')
      }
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
    if (!this.lease || this.retired) {
      return { ok: true }
    }
    const lease = this.lease
    const client = lease.client
    if (client?.isClosed || client !== getActiveRustPtyHostClient()) {
      const askedAtMs = performance.now()
      const claimed = await isDetachedRustPtyHostOwnedByAnotherDaemon().catch(() => false)
      if (this.lease !== lease) {
        return { ok: true }
      }
      if (!claimed && client && lease.bundlePath) {
        lease.takeBack ??= this.takeBack(lease, client, ctx).finally(() => {
          lease.takeBack = undefined
        })
        if ((await lease.takeBack) || this.lease !== lease) {
          return { ok: true }
        }
      }
      // Ownership publication can lag eviction.
      if (!claimed && this.postEvictionWaitMs < POST_EVICTION_WAIT_MS) {
        const retryMs = POST_EVICTION_RETRY_MS[this.postEvictionAbortRetries++] ?? 2_000
        this.postEvictionWaitMs += performance.now() - askedAtMs + retryMs
        this.armExportLease(retryMs)
        return { ok: true }
      }
      // A claimant that died before deleting the bundle would leave launch environments on disk.
      if (lease.bundlePath) {
        await removeExportedBundle(lease.bundlePath)
        if (this.lease !== lease) {
          return { ok: true }
        }
      }
      await this.retirement.commit(this.takeSource(), ctx)
      ctx.log().log('handover-retired-after-commit', { abandonedReason, claimed })
      return { ok: true }
    }
    let rolledBack: boolean
    try {
      rolledBack = await abortTerminalHostHandover(client)
    } catch (error) {
      if (this.lease === lease) {
        // A claim can cut the host off during this request; the next try then takes the terminals back.
        this.armExportLease(POST_EVICTION_RETRY_MS[this.postEvictionAbortRetries++])
      }
      throw error
    }
    if (this.lease === lease && rolledBack && lease.bundlePath) {
      HostTerminalLedger.setHandover(ctx.hostHandover().ledgerDir)
      lease.cleanup ??= removeExportedBundle(lease.bundlePath)
      await lease.cleanup
    }
    if (this.lease !== lease) {
      return { ok: true }
    }
    this.resetExportState()
    ctx.lifecycle().reevaluateIdleShutdown()
    ctx.log().log('handover-aborted', abandonedReason ? { abandonedReason } : undefined)
    return { ok: true }
  }

  /** False leaves everything as it was: the successor still holds the host, or the host is gone. */
  private async takeBack(
    lease: NonNullable<DaemonHandoverController['lease']>,
    client: RustPtyHostClient,
    ctx: DaemonHandoverContext
  ): Promise<boolean> {
    try {
      await takeBackSharedRustPtyHostClient(client)
    } catch (error) {
      ctx.log().log('handover-take-back-failed', { error: errorMessage(error) })
      return false
    }
    if (this.lease !== lease) {
      // Retirement won meanwhile, and a retiring daemon must not keep the host.
      await detachSharedRustPtyHostClient()
      return false
    }
    HostTerminalLedger.setHandover(ctx.hostHandover().ledgerDir)
    this.resetExportState()
    ctx.lifecycle().reevaluateIdleShutdown()
    await removeExportedBundle(lease.bundlePath ?? '')
    ctx.log().log('handover-taken-back')
    return true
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
    const releaseSelfKill = holdSelfKillForHandover()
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
        releaseSelfKill()
        ctx.lifecycle().reevaluateIdleShutdown()
      }
    })
  }

  private takeSource() {
    const source = this.lease
    this.clearExportLease()
    return source
  }

  private rebind(
    ...args: Parameters<DaemonHandoverController['rebindNow']>
  ): Promise<RebindEndpointResult> {
    const result = this.lastRebind.then(() => this.rebindNow(...args))
    this.lastRebind = result.catch(() => {})
    return result
  }

  private async rebindNow(
    payload: RebindEndpointRequest['payload'],
    clientId: string,
    ctx: DaemonHandoverContext
  ): Promise<RebindEndpointResult> {
    if (this.inFlightImports > 0) {
      throw new Error('Handover import still in progress')
    }
    const { socketPath, protocolVersion = this.servingVersion } = payload
    const refusal = this.versionChangeRefusal(protocolVersion, clientId, ctx)
    if (refusal) {
      return { rebound: false, reason: refusal }
    }
    // A terminal started meanwhile would lose the shared host this may release.
    this.movingAside = protocolVersion < this.protocolVersion
    try {
      await ctx.rebindEndpoint(payload)
      this.servingVersion = protocolVersion
      if (this.movingAside) {
        await releaseIdleTerminalHost(ctx)
      }
    } finally {
      this.movingAside = false
    }
    ctx.log().log('handover-endpoint-rebound', { socketPath, protocolVersion })
    return { rebound: true }
  }

  private versionChangeRefusal(
    version: number,
    clientId: string,
    ctx: DaemonHandoverContext
  ): string | null {
    if (version === this.servingVersion) {
      return null
    }
    const movesAside =
      version < this.protocolVersion && version >= this.protocolVersion - CHATS_ASIDE_ADDRESS_COUNT
    if (!movesAside && version !== this.protocolVersion) {
      return 'unsupported_version'
    }
    if (this.busy || this.retired) {
      return 'handover_already_in_progress'
    }
    if (ctx.admission().inFlight > 0) {
      return 'spawns_in_flight'
    }
    // Without chats the ordinary same-version handover can retire this daemon outright.
    if (movesAside && ctx.relays().idle()) {
      return 'no_chats'
    }
    // Another app would come back to an address that no longer has its terminals.
    return isSoleConnectedDaemonClient(ctx.connections(), clientId)
      ? null
      : 'other_clients_connected'
  }
}

/** A successor's terminals outlive it only in the shared host, which one daemon can hold at a time. */
async function releaseIdleTerminalHost(ctx: DaemonHandoverContext): Promise<void> {
  const { sessions, pendingCreations } = ctx.hostHandover()
  if (pendingCreations.size === 0 && ![...sessions.values()].some((session) => session.isAlive)) {
    await shutdownSharedRustPtyHostClient().catch(() => {})
  }
}
