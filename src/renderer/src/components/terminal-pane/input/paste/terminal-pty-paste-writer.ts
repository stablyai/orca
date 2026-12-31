import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-atlas-rebuild-interaction'

type TerminalPastePtyWriter = Pick<
  PtyTransport,
  'sendInput' | 'sendInputAccepted' | 'sendInputBatchAccepted'
>

export function writeTerminalPastePtyInput(
  transport: TerminalPastePtyWriter | undefined,
  data: string,
  inputKind: TerminalInputKind,
  signal?: AbortSignal,
  sameTerminalOnly = false
): boolean | Promise<boolean> {
  if (!transport) {
    return false
  }
  if (inputKind === 'driving') {
    noteTerminalWebglAtlasTyping()
  }
  // sendInput only queues writes; await sendInputAccepted so paste chunking respects PTY backpressure.
  const accepted = signal
    ? transport.sendInputAccepted?.(data, inputKind, { signal, sameTerminalOnly })
    : transport.sendInputAccepted?.(data, inputKind)
  return accepted ?? transport.sendInput(data, inputKind)
}

export function writeTerminalPastePtyInputBatch(
  transport: TerminalPastePtyWriter | undefined,
  chunks: readonly string[],
  inputKind: TerminalInputKind,
  signal?: AbortSignal
): Promise<boolean> {
  if (!transport?.sendInputBatchAccepted) {
    return Promise.resolve(false)
  }
  if (inputKind === 'driving') {
    noteTerminalWebglAtlasTyping()
  }
  return signal
    ? transport.sendInputBatchAccepted(chunks, inputKind, { signal })
    : transport.sendInputBatchAccepted(chunks, inputKind)
}
