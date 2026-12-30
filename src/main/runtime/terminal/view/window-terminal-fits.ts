import type { RemoteDesktopTerminalFloor } from '../layout/remote-desktop-terminal-floor'
import type { TerminalSizeControl } from '../layout/terminal-size-control'
import type { TerminalViewsDeps } from './terminal-views-contract'

export type WindowTerminalFits = Map<
  string,
  { mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }
>

/** Every terminal the window shows at a size some other device chose. */
export function readWindowTerminalFits(
  { records, ptyHost }: Pick<TerminalViewsDeps, 'records' | 'ptyHost'>,
  sizes: TerminalSizeControl,
  remoteDesktops: RemoteDesktopTerminalFloor
): WindowTerminalFits {
  const fits: WindowTerminalFits = new Map()
  for (const [ptyId, { mode, cols, rows }] of sizes.records.fitOverrides) {
    if (records.isOwnerPtyId(ptyId)) {
      fits.set(ptyId, { mode, cols, rows })
    }
  }
  for (const ptyId of remoteDesktops.ownerPtyIds()) {
    if (fits.has(ptyId) || !records.isOwnerPtyId(ptyId)) {
      continue
    }
    const size = ptyHost.getTerminalSize(ptyId)
    if (size) {
      fits.set(ptyId, { mode: 'remote-desktop-fit', ...size })
    }
  }
  return fits
}
