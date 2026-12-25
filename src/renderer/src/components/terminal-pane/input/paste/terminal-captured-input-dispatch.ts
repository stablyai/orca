import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { IDisposable } from '@xterm/xterm'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'

export function isCapturedPaneMounted(
  manager: PaneManager | null,
  pane: Pick<ManagedPane, 'id' | 'leafId'>
): boolean {
  return (
    manager
      ?.getPanes()
      .some((candidate) => candidate.id === pane.id && candidate.leafId === pane.leafId) === true
  )
}

type CapturedTerminalInputDispatch = {
  targetPaneMounted: boolean
  currentTransport: PtyTransport | undefined
  capturedTransport: PtyTransport | undefined
  capturedPtyId: string | null
  data: string
  onAccepted?: () => void
}

export type TerminalCapturedInputBinding = {
  requestWindowsShiftEnterReconfirmation?: () => void
  markShortcutTerminalInputSent?: () => void
}

export function sendCapturedTerminalInput({
  targetPaneMounted,
  currentTransport,
  capturedTransport,
  capturedPtyId,
  data,
  onAccepted
}: CapturedTerminalInputDispatch): boolean {
  if (
    !targetPaneMounted ||
    !capturedTransport ||
    capturedPtyId === null ||
    currentTransport !== capturedTransport ||
    capturedTransport.getPtyId() !== capturedPtyId
  ) {
    return false
  }
  const sent = capturedTransport.sendInput(data, 'driving')
  if (sent) {
    noteTerminalWebglAtlasTyping()
    onAccepted?.()
  }
  return sent
}

/** currentBinding arrives as the pane's raw xterm binding; only its identity is read. */
export function requestCapturedTerminalReconfirmation(
  currentBinding: IDisposable | TerminalCapturedInputBinding | undefined,
  capturedBinding: TerminalCapturedInputBinding | undefined
): void {
  if (currentBinding === capturedBinding) {
    capturedBinding?.requestWindowsShiftEnterReconfirmation?.()
  }
}
