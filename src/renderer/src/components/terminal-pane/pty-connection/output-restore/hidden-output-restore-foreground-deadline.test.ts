import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restorePtyModelsAfterPortReplacement } from '../../pty-transport/delivery/pty-model-restore-channel'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { bindForegroundOutputRefresh } from '../output/foreground-output-refresh'
import { bindHiddenOutputFloodRepaint } from './hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import { HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS } from './hidden-output-restore-limits'
import { bindHiddenOutputRestoreRequest } from './hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset,
  initializeHiddenOutputRestoreState
} from './hidden-output-restore-state'
import { bindSerializeHiddenOutputSnapshot } from './hidden-output-snapshot-serialize'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const LOCAL_PTY = 'local-pty'

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore installers under test read only the restore, transport and output fields provided here.
  return value as T
}

/** A revealed pane whose hidden-output restore is waiting on main's buffer snapshot. */
function createRevealedPane(getMainBufferSnapshot: () => Promise<unknown>, ptyId = LOCAL_PTY) {
  const writes: string[] = []
  const transport = { getPtyId: () => ptyId }
  vi.stubGlobal('window', { api: { pty: { getMainBufferSnapshot } } })
  const session = testDouble<ConnectPanePtySession>({
    pane: { id: 1, terminal: { options: { scrollback: 1000 } } },
    disposed: false,
    manager: {},
    deps: {
      isVisibleRef: { current: true },
      isActiveRef: { current: true },
      tabId: 'tab-1',
      paneTransportsRef: { current: new Map([[1, transport]]) }
    },
    transport,
    streamPosition: new TerminalStreamPosition(),
    transportStreamGeneration: 1,
    pendingHiddenSnapshotFit: null,
    hiddenStartupRendererQueryPending: '',
    hiddenRendererStateDirty: false,
    canUseMainBufferSnapshot: (id: string | null) => id === ptyId,
    canUseHiddenOutputSnapshot: (id: string | null) => id === ptyId,
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    salvageRendererQueriesFromDiscardedRestoreData: vi.fn(),
    answerSnapshotCoveredQueries: vi.fn(),
    ackHiddenOutputRestoreApplied: vi.fn(),
    rendererSequence: { record: vi.fn() },
    admitStreamBytes: (data: string) => data,
    applyMainBufferSnapshot: async (snapshot: { data: string }) => {
      writes.push(`snapshot:${snapshot.data}`)
    },
    writeAbandonedRestoreGap: () => writes.push('gap-reset'),
    writeRestoreUnavailableWarning: () => writes.push('unavailable-warning'),
    writePtyOutputToXterm: (data: string) => writes.push(data)
  })
  initializeHiddenOutputRestoreState(session)
  bindForegroundOutputRefresh(session)
  bindHiddenOutputFloodRepaint(session)
  bindHiddenOutputRestoreDemand(session)
  bindHiddenOutputRestoreChunk(session)
  bindHiddenOutputRestoreDrain(session)
  bindAbandonHiddenOutputRestore(session)
  bindSerializeHiddenOutputSnapshot(session)
  bindHiddenOutputRestoreRequest(session)
  bindHiddenOutputRestoreReset(session)
  return { session, writes }
}

/** Main's buffer-snapshot IPC, where each request is answered only when the test says so. */
function createSnapshotRequests() {
  const answers: ((snapshot: unknown) => void)[] = []
  const getMainBufferSnapshot = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        answers.push(resolve)
      })
  )
  const answer = (request: number): void => {
    answers[request]?.({ data: 'frame', cols: 80, rows: 24, seq: 100 })
  }
  return { getMainBufferSnapshot, answer }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('restores queued output lost on port replacement before draining later live bytes', async () => {
  const { session, writes } = createRevealedPane(async () => ({
    data: 'XY',
    cols: 80,
    rows: 24,
    seq: 2
  }))
  const subscribe = bindModelRestoreNeededSubscription(session)
  subscribe(LOCAL_PTY)
  try {
    session.writePtyOutputToXterm('X', true)
    // Y was queued on the retired port. Only the snapshot contains it.
    restorePtyModelsAfterPortReplacement()
    if (session.hiddenRestore.inFlight) {
      session.queueLiveChunkDuringRestore('Z', { seq: 3 })
      await session.hiddenRestore.inFlight
    } else {
      session.writePtyOutputToXterm('Z', true)
    }
    expect(writes.slice(-2)).toEqual(['snapshot:XY', 'Z'])
  } finally {
    subscribe(null)
  }
})

it('asks the program for lost inline images once, after the last snapshot', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRevealedPane(getMainBufferSnapshot)
  session.requestRemoteProgramRedraw = () => writes.push('ask-redraw')
  session.hiddenDropEpisodes.noteLostInlineImages()
  session.markHiddenOutputRestoreNeeded()
  session.deps.isVisibleRef.current = false
  answer(0)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual(['snapshot:frame'])

  session.deps.isVisibleRef.current = true
  session.requestHiddenOutputRestoreIfNeeded()
  session.noteHiddenOutputRestoreFloodBackpressure()
  answer(1)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual(['snapshot:frame', 'snapshot:frame'])

  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  answer(2)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(writes).toEqual(['snapshot:frame', 'snapshot:frame', 'snapshot:frame', 'ask-redraw'])
})
