import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { isTerminalPanePasteTargetCurrent } from '../paste/terminal-paste-target-state'

export type CapturedTerminalDropTarget = {
  paneId: number
  leafId: string
  ptyId: string | null
  incarnationId: string | null
  transport: PtyTransport
}

export function captureTerminalDropTarget(
  pane: { id: number; leafId: string },
  transport: PtyTransport
): CapturedTerminalDropTarget {
  return {
    paneId: pane.id,
    leafId: pane.leafId,
    ptyId: transport.getPtyId(),
    incarnationId: transport.getPtyIncarnationId?.() ?? null,
    transport
  }
}

/** A reconnect can rename the same process, or put another one behind the same name. */
function showsCapturedProcess(target: CapturedTerminalDropTarget): boolean {
  const incarnationId = target.transport.getPtyIncarnationId?.() ?? null
  return target.incarnationId !== null && incarnationId !== null
    ? incarnationId === target.incarnationId
    : target.transport.getPtyId() === target.ptyId
}

/** Includes a reconnecting transport that holds input: it delivers to the same terminal or not at all. */
export function getCurrentTerminalDropTransport(
  manager: PaneManager,
  paneTransports: Map<number, PtyTransport>,
  target: CapturedTerminalDropTarget
): PtyTransport | null {
  const { transport } = target
  const ptyId = transport.getPtyId()
  return target.ptyId !== null &&
    ptyId !== null &&
    showsCapturedProcess(target) &&
    isTerminalPanePasteTargetCurrent({ ...target, manager, paneTransports, ptyId })
    ? transport
    : null
}
