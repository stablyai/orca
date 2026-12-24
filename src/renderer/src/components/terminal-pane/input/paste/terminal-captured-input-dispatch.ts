import type { IDisposable, Terminal } from '@xterm/xterm'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'
import {
  markTerminalFollowOutput,
  syncTerminalScrollIntentFromViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'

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

/** Honor scrollOnUserInput when shortcut-resolved input bypasses xterm's own input path. */
export function scrollTerminalToBottomOnShortcutInput(terminal: Terminal): void {
  if (terminal.options.scrollOnUserInput === false) {
    return
  }
  if (terminal.buffer.active.baseY !== terminal.buffer.active.viewportY) {
    markTerminalFollowOutput(terminal)
    terminal.scrollToBottom()
  }
  syncTerminalScrollIntentFromViewport(terminal, { allowBufferShrink: true })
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
