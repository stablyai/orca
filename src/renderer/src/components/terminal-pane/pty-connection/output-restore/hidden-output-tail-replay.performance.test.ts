// Guards PR #56608: revealing a hidden terminal with a deep scrollback and a small missed delta
// previously triggered a full-scrollback snapshot restore instead of replaying only the missed tail.
import { Terminal } from '@xterm/headless'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deliverPulledPtyModelRestoreMarkers } from '../../pty-transport/delivery/pty-model-restore-channel'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { replayIntoTerminal } from '../../snapshots/replay-guard'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { bindHiddenOutputRestoreDemand } from './hidden-output-restore-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const PTY = 'pty-perf-1'
const EPISODE = 1

const terminals: Terminal[] = []
afterEach(() => terminals.splice(0).forEach((terminal) => terminal.dispose()))

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker handler and tail replay read only the restore, stream and output fields provided here.
  return value as T
}

describe('hidden output tail replay perf contract', () => {
  it('writes only the missed delta and requests zero snapshot restores regardless of scrollback depth', async () => {
    const terminal = new Terminal({ cols: 80, rows: 24, scrollback: 5_000, allowProposedApi: true })
    terminals.push(terminal)
    const replayingPanesRef = { current: new Map<number, number>() }
    const pane = { id: 1, terminal }
    const transport = { getPtyId: () => PTY, resetCrossChunkParserState: () => {} }
    const requestSnapshotRestore = vi.fn()
    const ackRestoreApplied = vi.fn()
    const session = testDouble<ConnectPanePtySession>({
      pane,
      disposed: false,
      hasReceivedPtyOutput: true,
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

    // Populate a full 5,000-row scrollback before hiding.
    const history = Array.from({ length: 5_000 }, (_, index) => `history line ${index}\r\n`).join(
      ''
    )
    const admitted = session.streamPosition.admit(PTY, history, {
      startSeq: 0,
      endSeq: history.length,
      startsAtGround: true,
      boundaryUnknown: false
    })
    await new Promise<void>((resolve) => terminal.write(admitted ?? '', resolve))

    let revealWrittenChars = 0
    const origWrite = terminal.write.bind(terminal)
    terminal.write = (data, callback) => {
      revealWrittenChars += data.length
      origWrite(data, callback)
    }

    const delta = 'missed-while-hidden\r\n'
    deliverPulledPtyModelRestoreMarkers([
      {
        id: PTY,
        reason: 'unhide',
        markerSeq: history.length + delta.length,
        hiddenDropEpisode: EPISODE,
        hiddenTail: {
          data: delta,
          startSeq: history.length,
          endSeq: history.length + delta.length,
          cols: 80,
          rows: 24
        }
      }
    ])
    await new Promise<void>((resolve) => origWrite('', resolve))
    await Promise.resolve()

    expect(requestSnapshotRestore).toHaveBeenCalledTimes(0)
    expect(revealWrittenChars).toBe(delta.length)
    expect(ackRestoreApplied.mock.calls).toEqual([[PTY, EPISODE]])
  })
})
