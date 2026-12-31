import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalSnapshotUnavailableReason } from '#shared/terminal/replay/terminal-snapshot-unavailability'
import type {
  TerminalOutputFrameChunk,
  TerminalOutputMeta
} from '../../terminal/terminal-output-frame-chunks'
import type { TerminalOutputBatcher } from './terminal-output-batcher'
import type { TerminalReplyQueryScanState } from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import type { YieldedTerminalQuery } from './terminal-multiplex-yielded-queries'
import type { SentRecoveryImage } from './terminal-multiplex-recovery-image'
import type {
  UnreadTerminalOutput,
  UnreadOutputReader
} from '#shared/terminal/output/unread-terminal-output'

export type SnapshotFrameOptions = {
  kind: 'scrollback' | 'resized'
  cols: number
  rows: number
  data: string
  requestId?: number
  displayMode?: string
  reason?: string
  seq?: number
  cwd?: string | null
  truncated?: boolean
  truncatedByByteBudget?: boolean
  /** History rows this image carries above its screen; 0 tells the client to keep its own. */
  scrollbackRows?: number
  // Distinguish temporary unavailability from an empty buffer; omit on success.
  unavailable?: TerminalSnapshotUnavailableReason
  source?: 'headless' | 'renderer'
  oscLinks?: TerminalOscLinkRange[]
  pendingEscapeTailAnsi?: string
  /** Effective kitty flags proven at this frame's own `seq`. */
  kittyKeyboardFlags?: number
  alternateScreen?: boolean
  terminalOwner?: 'shell'
  /** The host's tracked title when this image was taken. */
  lastTitle?: string
  /** The program follows light/dark switches (mode 2031); desktop viewers only. */
  mode2031Subscribed?: boolean
}

export type SerializedSnapshot = {
  data: string
  scrollbackAnsi?: string
  cols: number
  rows: number
  seq?: number
  cwd?: string | null
  source?: 'headless' | 'renderer'
  oscLinks?: TerminalOscLinkRange[]
  scrollbackRows: number
  truncatedByByteBudget: boolean
  pendingEscapeTailAnsi?: string
  kittyKeyboardFlags?: number
  alternateScreen?: boolean
  terminalOwner?: 'shell'
  lastTitle?: string
} | null

export type TerminalViewportClient = {
  id: string
  type?: 'mobile' | 'desktop'
}

type UnreadOutputOfStream = {
  reader: UnreadOutputReader
  output: UnreadTerminalOutput
  release: () => void
}

export type TerminalMultiplexStream = {
  streamId: number
  terminal: string
  ptyId: string
  client: TerminalViewportClient | undefined
  isMobile: boolean
  ackOutput: boolean
  ackInFlightBytes: number
  ackWindowBytes: number
  exitDrainTimer?: ReturnType<typeof setTimeout>
  supportsOutputPause: boolean
  // Why: lets the client skip the reveal snapshot when a pause discarded nothing.
  supportsOutputPauseDropNotice: boolean
  pausedOutputDropNoticeSent: boolean
  supportsWriteUnavailable: boolean
  // Also sends WriteUnavailable unprompted when the PTY's daemon endpoint drops.
  supportsEndpointLossNotice: boolean
  // Set only when the client negotiated `inputAck`; sequenced Input frames are then deduped and acked.
  inputSessionId: string | null
  // Client tags synthetic query replies with TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY so user-typed modified F3 stays driving input.
  supportsQueryReplyInputFlag: boolean
  // Unsequenced input runs one frame at a time so a chunked paste cannot interleave with later frames.
  unsequencedInputTail: Promise<unknown>
  outputPaused: boolean
  supportsOutputCadence: boolean
  supportsDesktopViewportClaims: boolean
  desktopClaimTail: Promise<boolean>
  // Only this stream's floor may be released on detach.
  registeredRemoteDesktopDriver: boolean
  remoteDesktopSubscriptionKey: string
  pendingRemoteDesktopViewport: { cols: number; rows: number } | null
  buffering: boolean
  /** Exit can replay only a continuous run of output since the snapshot request. */
  canDrainSnapshotOutput?: boolean
  ackPendingOutput: TerminalOutputFrameChunk[]
  ackPendingOutputBytes: number
  ackPendingOutputOverflowed: boolean
  /** Held output was dropped after the recovery image in flight was taken, so that image may miss it. */
  ackRecoveryImageOutdated: boolean
  ackRecoverySnapshotInFlight: boolean
  // Output sent before the last recovery image and not yet acknowledged; the next image waits for it so images cannot stack up on a slow link.
  ackRecoveryAwaitedBytes: number
  // Pending headroom granted while paced; kept until the queue drains so leaving alt cannot force an overflow.
  ackPendingHoldbackBytes: number
  // Paced window the last admission used (null when unpaced), so its send records the same decision.
  ackAdmittedPacedWindowBytes: number | null
  // Output outran the window since an ACK last found the queue empty; a recovery clears the queue, not the backlog.
  ackOutputWaited: boolean
  yieldedQueries: YieldedTerminalQuery[]
  yieldedQueryScan: TerminalReplyQueryScanState
  /** A recovery went out screen-only while the link was saturated; history follows once it drains. */
  ackRecoveryHistoryOwed: boolean
  /** Without this, late output goes out whole although an image shows it: the app's prompt detection needs it. */
  readsCoveredOutput: boolean
  recoveryImage: SentRecoveryImage | null
  /** The last image sent for a tagged request; the viewer may show it. */
  answeredImage?: { seq: number; numbering: number }
  /** The output that this viewer has yet to get. Only viewers that `readsCoveredOutput` keep it. */
  unreadOutput: UnreadOutputOfStream | null
  /** The escape that an image or a stand-in leaves the viewer in, until output goes out behind it. */
  openEscape?: string
  /** End of the output that overflow dropped; an image still on its way may not show all of it. */
  droppedThroughSeq: number
  lastOutputAt: number
  /** The last image lacks the end of the output, which this process can show without waiting for a slow source. */
  owesEnd?: boolean
  /** The viewer asked for an image and has got none since; a pause can end the recovery image that was to answer it. */
  owesImage?: boolean
  pendingOutput: TerminalOutputChunk[]
  pendingOutputBytes: number
  pendingOutputOverflowed: boolean
  // Cols the mobile client last rewrapped to; re-stream full scrollback only when width actually changes.
  lastResizeCols: number | undefined
  resizeGeneration: number
  outputBatcher: TerminalOutputBatcher
  unsubscribeData: () => void
  unsubscribeResize: () => void
  unsubscribeFit: () => void
  unsubscribeDriver: () => void
  unregisterBinaryHandler: () => void
  // Lets the exit drain read the host's screen after the PTY's exit would have disposed it.
  releaseHeldScreen: () => void
  // Abort on detach: runtime releases exit-waiters only on real PTY exit, so long-lived agents would leak them.
  exitWaiterAbort: AbortController
}

export type TerminalOutputChunk = {
  data: string
  bytes: number
  meta?: TerminalOutputMeta
}
