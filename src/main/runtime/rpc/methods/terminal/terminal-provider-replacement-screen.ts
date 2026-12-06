import { Buffer } from 'node:buffer'
import type { RuntimeTerminalReplacementScreen } from '../../../terminal/output/runtime-terminal-stream-consumers'
import type { TerminalStreamOpcode } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { sendSnapshotFrames } from './terminal-snapshot-publication'

// Do not bypass the existing bounded recovery-image envelope for provider frames.
const MAX_PROVIDER_REPLACEMENT_BYTES = 2 * 1024 * 1024

export function sendProviderReplacementScreen(
  sendFrame: (
    opcode: TerminalStreamOpcode,
    payload?: Uint8Array<ArrayBufferLike>
  ) => boolean | void,
  screen: RuntimeTerminalReplacementScreen,
  displayMode: string
): boolean {
  if (Buffer.byteLength(screen.data) > MAX_PROVIDER_REPLACEMENT_BYTES) {
    return false
  }
  return sendSnapshotFrames(sendFrame, {
    kind: 'resized',
    reason: 'provider-reattach',
    cols: screen.cols,
    rows: screen.rows,
    displayMode,
    source: 'headless',
    data: screen.data
  }).published
}
