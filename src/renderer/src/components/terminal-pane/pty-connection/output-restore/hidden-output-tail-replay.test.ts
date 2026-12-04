import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyHiddenOutputTail } from '../../../../../../shared/terminal/replay/pty-model-restore-marker'
import { installTerminalCapabilityReplyHandlers } from '../../emulation/terminal-capability-replies'
import { deliverPulledPtyModelRestoreMarkers } from '../../pty-transport/delivery/pty-model-restore-channel'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { isPaneReplaying, replayIntoTerminal } from '../../snapshots/replay-guard'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { bindHiddenOutputRestoreDemand } from './hidden-output-restore-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const PTY = 'pty-1'
const EPISODE = 7
const PAINTED = 'prompt$ '
const DA1 = '\x1b[c'

const terminals: Terminal[] = []
afterEach(() => terminals.splice(0).forEach((terminal) => terminal.dispose()))

/** A mounted pane that painted `PAINTED` (seq 0..8) and was then hidden. */
function createRevealedPane(scrollback = 5_000) {
  const terminal = new Terminal({ cols: 80, rows: 24, scrollback, allowProposedApi: true })
  terminals.push(terminal)
  const replayingPanesRef = { current: new Map<number, number>() }
  const pane = { id: 1, terminal }
  const replies: string[] = []
  installTerminalCapabilityReplyHandlers({
    terminal: { cols: 80, rows: 24, element: undefined, options: {} },
    parser: terminal.parser,
    sendInput: (data) => {
      replies.push(data)
    },
    isReplaying: () => isPaneReplaying(replayingPanesRef, pane.id)
  })
  let writtenChars = 0
  const write = terminal.write.bind(terminal)
  terminal.write = (data, callback) => {
    writtenChars += data.length
    write(data, callback)
  }
  const transport = { getPtyId: () => PTY, resetCrossChunkParserState: () => {} }
  const requestSnapshotRestore = vi.fn()
  const ackRestoreApplied = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker handler and tail replay read only these restore, stream and output fields.
  const session = {
    pane,
    disposed: false,
    transport,
    transportStreamGeneration: 1,
    deps: {
      isVisibleRef: { current: true },
      replayingPanesRef,
      paneTransportsRef: { current: new Map([[pane.id, transport]]) }
    },
    streamPosition: new TerminalStreamPosition(),
    kittyKeyboardModes: { scan: () => {} },
    agentCompletionCoordinator: { observeHiddenOutputActivity: () => {} },
    modelRestoreSubscribedPtyId: null,
    unregisterModelRestoreNeeded: null,
    hiddenOutputRestoreNeeded: false,
    hiddenOutputRestoreInFlight: null,
    hiddenOutputRestoreScheduled: false,
    hiddenOutputRestoreRetryDeferred: false,
    hiddenOutputRestorePendingChunks: [],
    hiddenOutputRestorePendingOverflow: false,
    hiddenOutputRestorePtyId: null,
    hiddenOutputRestoreLatestDropEpisode: null,
    hiddenOutputRestoreDisclosedGap: null,
    hiddenRendererStateDirty: false,
    hiddenStartupRendererQueryPending: '',
    deferredReattachLiveData: null,
    pendingReplayData: null,
    restoredSnapshotBaselinePtyId: null,
    restoredSnapshotBaselineSeq: null,
    restoredSnapshotExpectedStartSeq: null,
    isHiddenDeliveryGateManagedPty: () => true,
    canUseHiddenOutputSnapshot: () => true,
    isForegroundRestoreBackpressureContext: () => false,
    revokeHiddenGraphicsAfterGap: () => false,
    writeReplayData: (data: string) => replayIntoTerminal(pane as never, replayingPanesRef, data),
    writePtyOutputToXterm: (data: string) => terminal.write(data),
    recordRendererOrderedSeq: () => {},
    requestHiddenOutputRestoreIfNeeded: requestSnapshotRestore,
    ackHiddenOutputRestoreApplied: ackRestoreApplied
  } as unknown as ConnectPanePtySession
  bindHiddenOutputRestoreDemand(session)
  bindModelRestoreNeededSubscription(session)(PTY)
  terminal.write(session.streamPosition.admit(PTY, PAINTED, liveDelivery(0, PAINTED)) ?? '')
  const writtenBeforeReveal = writtenChars
  const settle = async (): Promise<void> => {
    await new Promise<void>((resolve) => terminal.write('', resolve))
    await Promise.resolve()
  }
  return {
    session,
    terminal,
    replies,
    requestSnapshotRestore,
    ackRestoreApplied,
    settle,
    revealWrittenChars: () => writtenChars - writtenBeforeReveal,
    unhide: (hiddenTail: PtyHiddenOutputTail) =>
      deliverPulledPtyModelRestoreMarkers([
        {
          id: PTY,
          reason: 'unhide',
          markerSeq: hiddenTail.endSeq,
          hiddenDropEpisode: EPISODE,
          hiddenTail
        }
      ])
  }
}

function liveDelivery(startSeq: number, data: string) {
  return { startSeq, endSeq: startSeq + data.length, startsAtGround: true, boundaryUnknown: false }
}

function tailAt(startSeq: number, data = `tick${DA1}\r\n`): PtyHiddenOutputTail {
  return { data, startSeq, endSeq: startSeq + data.length, cols: 80, rows: 24 }
}

describe('hidden output tail replay on reveal', () => {
  it.each([5_000, 50_000])(
    'replays a small hidden delta with no snapshot restore at %i scrollback rows',
    async (scrollback) => {
      const pane = createRevealedPane(scrollback)
      const tail = tailAt(PAINTED.length)
      pane.unhide(tail)
      await pane.settle()

      expect(pane.requestSnapshotRestore).not.toHaveBeenCalled()
      // Reveal work is the delta, whatever the scrollback depth.
      expect(pane.revealWrittenChars()).toBe(tail.data.length)
      expect(pane.terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('prompt$ tick')
      expect(pane.ackRestoreApplied.mock.calls).toEqual([[PTY, EPISODE]])
      expect(pane.session.streamPosition.continuesExactlyAt(PTY, tail.endSeq)).toBe(true)
      // Main answered the tail's DA1 at ingestion; only live queries may reply.
      expect(pane.replies).toEqual([])
      pane.terminal.write(DA1)
      await pane.settle()
      expect(pane.replies).toEqual(['\x1b[?1;2c'])
    }
  )

  it.each([
    ['the tail starts past bytes xterm never parsed', (_pane) => tailAt(PAINTED.length + 1)],
    [
      'hidden stragglers left xterm dirty',
      (pane) => {
        pane.session.hiddenRendererStateDirty = true
        return tailAt(PAINTED.length)
      }
    ],
    [
      'the PTY grid no longer matches the view',
      (_pane) => ({ ...tailAt(PAINTED.length), cols: 100 })
    ],
    [
      'the pane remounted with a fresh stream position',
      (pane) => {
        pane.session.streamPosition = new TerminalStreamPosition()
        return tailAt(PAINTED.length)
      }
    ]
  ] satisfies [string, (pane: ReturnType<typeof createRevealedPane>) => PtyHiddenOutputTail][])(
    'restores from one snapshot instead when %s',
    async (_name, arrange) => {
      const pane = createRevealedPane()
      pane.unhide(arrange(pane))
      await pane.settle()

      expect(pane.requestSnapshotRestore).toHaveBeenCalledTimes(1)
      expect(pane.session.hiddenOutputRestoreNeeded).toBe(true)
      expect(pane.ackRestoreApplied).not.toHaveBeenCalled()
      expect(pane.terminal.buffer.active.getLine(0)?.translateToString(true)).toBe(PAINTED)
      expect(pane.replies).toEqual([])
    }
  )
})
