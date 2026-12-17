import type { PtyCellSize } from '../../../../shared/terminal/pty/pty-cell-size'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { ptySizes } from '../delivery/visibility-state'
import { tryGetProviderForPty } from '../provider/registry'
import { getPtyIpc } from '../pty-host-bindings'
import type { PtyIpcSession } from '../session'

type PtyResizeArgs = { id: string; cols: number; rows: number; cell?: PtyCellSize }

// Geometry must share the runtime's synchronous ordering, even during session activation.
export function installPtyRendererGeometry(
  { runtime, ptyWindowHolders }: Pick<PtyIpcSession, 'runtime' | 'ptyWindowHolders'>,
  invalidateTail: (id: string) => void
): void {
  const ipcMain = getPtyIpc()
  // Fire-and-forget resize avoids an empty acknowledgement round trip.
  ipcMain.removeAllListeners('pty:resize')
  ipcMain.on('pty:resize', (event, args: PtyResizeArgs) => {
    if (
      isHostShuttingDown() ||
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    // Fit overrides remeasure all panes; suppress the cascade so background full-width measurements cannot resize PTYs.
    if (runtime?.isResizeSuppressed()) {
      return
    }
    // Enforce viewer-owned geometry in main too; renderer presence state lags by one IPC hop (docs/mobile-presence-lock.md).
    const mobileOwnsResize = runtime?.getDriver(args.id).kind === 'mobile'
    const remoteDesktopOwnsResize = runtime?.isRemoteDesktopResizeDriven?.(args.id) === true
    if (mobileOwnsResize || remoteDesktopOwnsResize) {
      if (remoteDesktopOwnsResize) {
        runtime?.recordRemoteDesktopHostReclaimTarget(args.id, args.cols, args.rows)
      }
      return
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider) {
      return
    }
    const previousSize = ptySizes.get(args.id)
    try {
      provider.resize(args.id, args.cols, args.rows, args.cell)
    } catch {
      return
    }
    ptySizes.set(args.id, { cols: args.cols, rows: args.rows })
    if (previousSize && (previousSize.cols !== args.cols || previousSize.rows !== args.rows)) {
      invalidateTail(args.id)
    }
    runtime?.onExternalPtyResize(args.id, args.cols, args.rows)
  })

  // Measurement-only reports update desktop restore geometry while viewer-owned resizing is blocked (docs/mobile-fit-hold.md).
  ipcMain.removeAllListeners('pty:reportGeometry')
  ipcMain.on('pty:reportGeometry', (event, args: { id: string; cols: number; rows: number }) => {
    if (
      isHostShuttingDown() ||
      typeof args?.id !== 'string' ||
      !args.id ||
      !ptyWindowHolders.isHoldingWindowEvent(event, args.id)
    ) {
      return
    }
    runtime?.recordRendererGeometry(args.id, args.cols, args.rows)
  })
}
