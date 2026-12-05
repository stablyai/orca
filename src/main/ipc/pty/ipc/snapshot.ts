import { getPtyIpc } from '../pty-host-bindings'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { tryGetProviderForPty } from '../provider/registry'
import { providerSnapshotRequiredPtys } from '../delivery/visibility-state'
import type { PtyPendingDataDrainQueue } from '../delivery/pty-pending-data-drain-queue'
import {
  getPtyRendererDeliveryDebugSnapshot,
  installPowerSignalBreadcrumbs,
  resetPtyRendererDeliveryDebug,
  type PtyRendererDeliveryDebugSnapshot
} from '../delivery/debug'

function normalizeSnapshotScrollbackRows(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.max(0, Math.min(50_000, Math.floor(value)))
}

export function installPtySnapshotIpcHandlers(deps: {
  runtime?: OrcaRuntimeService
  pendingData: PtyPendingDataDrainQueue
}): void {
  const ipcMain = getPtyIpc()
  const { runtime, pendingData } = deps

  ipcMain.handle(
    'pty:getMainBufferSnapshot',
    async (
      _event,
      args: { id?: unknown; opts?: { scrollbackRows?: unknown } }
    ): Promise<{
      data: string
      frameRestoreAnsi?: string
      cols: number
      rows: number
      cwd?: string | null
      lastTitle?: string
      seq?: number
      pendingDeliveryStartSeq?: number
      source?: 'headless' | 'renderer'
      alternateScreen?: boolean
      scrollbackAnsi?: string
      pendingEscapeTailAnsi?: string
      kittyKeyboardFlags?: number
      terminalOwner?: 'shell'
    } | null> => {
      if (!runtime || typeof args?.id !== 'string' || args.id.length === 0) {
        return null
      }
      const scrollbackRows = normalizeSnapshotScrollbackRows(args.opts?.scrollbackRows)
      try {
        const runtimeSeqBeforeSnapshot = runtime.getPtyOutputSequence(args.id)
        const providerSnapshotRequired = providerSnapshotRequiredPtys.has(args.id)
        const providerSnapshot = providerSnapshotRequired
          ? await tryGetProviderForPty(args.id)?.getBufferSnapshot?.(args.id, {
              scrollbackRows
            })
          : null
        // Main's retained tail cannot replace full history after a data gap.
        if (providerSnapshotRequired && !providerSnapshot) {
          return null
        }
        const snapshot =
          providerSnapshot ??
          (await runtime.serializeHiddenOutputRecoveryBuffer(args.id, {
            scrollbackRows
          }))
        if (!snapshot || typeof snapshot.seq !== 'number') {
          return snapshot
        }
        // Include the pending-queue boundary so restore deduplication cannot swallow unseen live chunks.
        const pending = pendingData.get(args.id)
        if (pending && typeof pending.startSeq !== 'number') {
          return snapshot
        }
        // Runtime recovery can return a provider snapshot ahead of main's stream; floor with
        // runtime seq so the renderer keeps its dedup baseline for still-undelivered bytes.
        const runtimeSeqAfterSnapshot = runtime.getPtyOutputSequence(args.id)
        return {
          ...snapshot,
          pendingDeliveryStartSeq: Math.min(
            pending?.startSeq ?? runtimeSeqAfterSnapshot,
            runtimeSeqBeforeSnapshot,
            snapshot.seq
          )
        }
      } catch {
        return null
      }
    }
  )

  // Restore title only; replay must not repeat historical attention effects (terminal-side-effect-authority.md).
  ipcMain.handle('pty:sideEffectSnapshot', (_event, args: { id: string }) => {
    if (!runtime || typeof args?.id !== 'string' || args.id.length === 0) {
      return null
    }
    return runtime.getTerminalSideEffectSnapshot(args.id)
  })

  installPowerSignalBreadcrumbs()
  ipcMain.handle('pty:getRendererDeliveryDebugSnapshot', (): PtyRendererDeliveryDebugSnapshot => {
    return getPtyRendererDeliveryDebugSnapshot()
  })
  ipcMain.handle('pty:resetRendererDeliveryDebug', (): void => {
    resetPtyRendererDeliveryDebug()
  })
}
