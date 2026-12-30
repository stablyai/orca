import type { RemoteRuntimeMultiplexedTerminalCallbacks } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import type { ProcessPtyOutputOptions } from '../../output/pty-output-processor'

type SnapshotMeta = Parameters<RemoteRuntimeMultiplexedTerminalCallbacks['onSnapshot']>[1]

/** How the pane replays a picture the host pushed; without `meta`, only what is true of every snapshot. */
export function snapshotReplayOptions(meta?: SnapshotMeta): ProcessPtyOutputOptions {
  return {
    replayingBufferedData: true,
    suppressAttentionEvents: true,
    ...(meta?.pendingEscapeTailAnsi !== undefined
      ? { pendingEscapeTailAnsi: meta.pendingEscapeTailAnsi }
      : {}),
    // Owner-proven flags require their snapshot sequence boundary; unsequenced images supply no protocol evidence.
    ...(meta?.kittyKeyboardFlags !== undefined && meta.seq !== undefined
      ? { kittyKeyboardFlags: meta.kittyKeyboardFlags }
      : {}),
    ...(meta?.seq !== undefined ? { snapshotSeq: meta.seq } : {}),
    ...(meta?.terminalOwner && meta.seq !== undefined ? { terminalOwner: meta.terminalOwner } : {}),
    ...(meta?.lastTitle !== undefined && meta.seq !== undefined
      ? { lastTitle: meta.lastTitle }
      : {}),
    ...(meta?.alternateScreen !== undefined && meta.seq !== undefined
      ? { alternateScreen: meta.alternateScreen }
      : {}),
    // Dimensions belong to the image independently of seq; absent/zero values fall back to the pane grid.
    ...(meta?.cols !== undefined && meta.rows !== undefined
      ? { snapshotCols: meta.cols, snapshotRows: meta.rows }
      : {}),
    ...(meta?.carriesHistory ? { carriesHistory: true } : {}),
    carriesNormalBuffer: true
  }
}
