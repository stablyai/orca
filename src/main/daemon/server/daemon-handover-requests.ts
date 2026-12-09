import { dirname } from 'node:path'
import {
  detachSharedRustPtyHostClient,
  getActiveRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import {
  abortTerminalHostHandover,
  detachTerminalHostSessionsForHandover,
  exportTerminalHostHandover,
  importTerminalHostHandover,
  type TerminalHostHandoverAccess
} from '../terminal-host/terminal-host-handover'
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

export class DaemonHandoverController {
  private exporting = false
  private retired = false
  private inFlightImports = 0
  private exportedRustClient: RustPtyHostClient | null = null
  private lastImport: {
    bundlePath: string
    promise: Promise<{ ok: true; importedCount: number; failedCount: number }>
  } | null = null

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
    if (request.type === 'exportHandoverState') {
      return this.exportState(ctx)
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

  private async exportState(ctx: DaemonHandoverContext): Promise<unknown> {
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
    this.exportedRustClient = getActiveRustPtyHostClient()
    try {
      const result = await exportTerminalHostHandover(ctx.hostHandover(), dirname(ctx.tokenPath()))
      if (!result.ok) {
        this.exporting = false
        this.exportedRustClient = null
      } else {
        ctx.log().log('handover-exported', { count: result.exportedCount })
      }
      return result
    } catch (error) {
      this.exporting = false
      this.exportedRustClient = null
      throw error
    }
  }

  private async abortState(ctx: DaemonHandoverContext): Promise<{ ok: true }> {
    this.exporting = false
    this.exportedRustClient = null
    await abortTerminalHostHandover()
    ctx.log().log('handover-aborted')
    return { ok: true }
  }

  private importState(
    payload: {
      bundlePath: string
      rustHostEndpoint: { socketPath: string; tokenPath: string; pidPath: string }
    },
    ctx: DaemonHandoverContext
  ): Promise<{ ok: true; importedCount: number; failedCount: number }> {
    if (this.lastImport?.bundlePath === payload.bundlePath) {
      return this.lastImport.promise
    }
    this.inFlightImports += 1
    let failed = false
    let promise!: Promise<{ ok: true; importedCount: number; failedCount: number }>
    promise = (async () => {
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
        return {
          ok: true as const,
          importedCount: result.importedCount,
          failedCount: result.failedCount
        }
      } catch (error) {
        failed = true
        if (this.lastImport?.promise === promise) {
          this.lastImport = null
        }
        throw error
      } finally {
        this.inFlightImports -= 1
        ctx.lifecycle().reevaluateIdleShutdown()
      }
    })()
    if (!failed) {
      this.lastImport = { bundlePath: payload.bundlePath, promise }
    }
    return promise
  }

  private async completeRetirement(
    clientId: string,
    requestId: string,
    ctx: DaemonHandoverContext
  ): Promise<{ retiring: true }> {
    this.retired = true
    ctx.log().log('handover-retirement-begin')
    const serverClose = ctx.lifecycle().beginOrdinaryShutdownFence()
    detachTerminalHostSessionsForHandover(ctx.hostHandover())
    const exportedClient = this.exportedRustClient
    this.exportedRustClient = null
    if (!exportedClient || getActiveRustPtyHostClient() === exportedClient) {
      await detachSharedRustPtyHostClient()
    }
    const controlSocket = ctx.connections().get(clientId)?.controlSocket
    if (controlSocket) {
      ctx.lifecycle().deferRpcShutdownUntilReply(clientId, requestId, controlSocket, serverClose)
    } else {
      ctx.lifecycle().finishRpcShutdownWithoutReply(serverClose)
    }
    return { retiring: true }
  }

  private async rebind(
    payload: { socketPath: string; tokenPath: string; pidPath?: string },
    ctx: DaemonHandoverContext
  ): Promise<{ rebound: true }> {
    await ctx.rebindEndpoint(payload)
    ctx.log().log('handover-endpoint-rebound', { socketPath: payload.socketPath })
    return { rebound: true }
  }
}
