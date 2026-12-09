import { ImageAddon } from '@xterm/addon-image'
import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtyHiddenOutputTail } from '../../../../../../shared/terminal/replay/pty-model-restore-marker'
import { queuedByTerminal } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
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
afterEach(() => {
  for (const terminal of terminals.splice(0)) {
    queuedByTerminal.delete(terminal)
    terminal.dispose()
  }
})

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker handler and tail replay read only the restore, stream and output fields provided here.
  return value as T
}

/** A mounted pane that painted `PAINTED` (seq 0..8) and was then hidden, or that was hidden before its first byte. */
function createRevealedPane({ painted = true } = {}) {
  const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 5_000, allowProposedApi: true })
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
  const transport = { getPtyId: () => PTY, resetCrossChunkParserState: () => {} }
  const requestSnapshotRestore = vi.fn()
  const ackRestoreApplied = vi.fn()
  const session = testDouble<ConnectPanePtySession>({
    pane,
    disposed: false,
    hasReceivedPtyOutput: painted,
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
    writeReplayData: (data: string) =>
      replayIntoTerminal(
        testDouble<Parameters<typeof replayIntoTerminal>[0]>(pane),
        replayingPanesRef,
        data
      ),
    writePtyOutputToXterm: (data: string) => terminal.write(data),
    recordRendererOrderedSeq: () => {},
    requestHiddenOutputRestoreIfNeeded: requestSnapshotRestore,
    ackHiddenOutputRestoreApplied: ackRestoreApplied
  })
  bindHiddenOutputRestoreDemand(session)
  bindModelRestoreNeededSubscription(session)(PTY)
  if (painted) {
    terminal.write(session.streamPosition.admit(PTY, PAINTED, liveDelivery(0, PAINTED)) ?? '')
  }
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
  it('replays a small hidden delta under the replay guard and ACKs after parse', async () => {
    const pane = createRevealedPane()
    const tail = tailAt(PAINTED.length)
    pane.unhide(tail)
    await pane.settle()

    expect(pane.requestSnapshotRestore).not.toHaveBeenCalled()
    expect(pane.terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('prompt$ tick')
    expect(pane.ackRestoreApplied.mock.calls).toEqual([[PTY, EPISODE]])
    expect(pane.session.streamPosition.continuesExactlyAt(PTY, tail.endSeq)).toBe(true)
    // Main answered the tail's DA1 at ingestion; only live queries may reply.
    expect(pane.replies).toEqual([])
    pane.terminal.write(DA1)
    await pane.settle()
    expect(pane.replies).toEqual(['\x1b[?1;2c'])
  })

  it('replays a Kitty image printed before the pane was first shown, without forwarding its replies', async () => {
    const pane = createRevealedPane({ painted: false })
    pane.terminal.loadAddon(new ImageAddon({ kittySupport: true, enableSizeReports: false }))
    const forwarded: string[] = []
    // pty-input-forward's replay gate: xterm-generated replies reach the PTY only outside a replay.
    pane.terminal.onData((data) => {
      if (!isPaneReplaying(pane.session.deps.replayingPanesRef, pane.session.pane.id)) {
        forwarded.push(data)
      }
    })
    // a=q replies synchronously; a=T replies only after its asynchronous image display settles.
    const query = '\x1b_Ga=q,i=5,s=1,v=1,f=24;AAAA\x1b\\'
    const image = '\x1b_Ga=T,i=6,s=1,v=1,f=24;AAAA\x1b\\'
    const tail = tailAt(0, `img${query}${image}\r\n`)
    pane.unhide(tail)
    await pane.settle()

    expect(pane.requestSnapshotRestore).not.toHaveBeenCalled()
    expect(pane.terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('img')
    expect(pane.ackRestoreApplied.mock.calls).toEqual([[PTY, EPISODE]])
    expect(pane.session.streamPosition.continuesExactlyAt(PTY, tail.endSeq)).toBe(true)
    expect(forwarded).toEqual([])
    pane.terminal.write(query)
    await pane.settle()
    expect(forwarded).toEqual(['\x1b_Gi=5;OK\x1b\\'])
  })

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
    ['the tail restarts a stream xterm already parsed', (_pane) => tailAt(0)],
    [
      'the pane remounted with a fresh stream position',
      (pane) => {
        pane.session.streamPosition = new TerminalStreamPosition()
        return tailAt(PAINTED.length)
      }
    ],
    [
      'unflushed pre-hide bytes are still queued for xterm',
      (pane) => {
        queuedByTerminal.set(
          pane.terminal,
          testDouble<Parameters<typeof queuedByTerminal.set>[1]>({ chunks: [{ data: 'pending' }] })
        )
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
