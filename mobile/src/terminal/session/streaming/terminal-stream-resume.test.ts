import { describe, expect, it, vi } from 'vitest'
import {
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  encodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../../../src/shared/terminal/stream/terminal-stream-protocol'
import { mobileNativeChatTerminalCapabilities } from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import { handleTerminalBinaryFrame } from '../../../transport/rpc/rpc-client-terminal-binary-frame'
import { TerminalUnreadableFrameResets } from '../../../transport/rpc/terminal-unreadable-frame-resets'
import {
  createTerminalDocumentWrites,
  createTerminalOutputAck,
  writeTerminalStreamOutput
} from '../../output-flow/terminal-output-ack'
import { MobileTerminalDiagnostics } from '../mobile-terminal-diagnostics'
import { TerminalForegroundRecoveryCoordinator } from '../../webview/terminal-foreground-recovery'
import type {
  TerminalInit,
  TerminalWebViewHandle,
  TerminalWriteParseStatus
} from '../../webview/terminal-webview-contract'
import type { TerminalWebViewCommand } from '../../webview/terminal-webview-messages'
import { createTerminalWebViewReadyPromises } from '../../webview/terminal-webview-ready-promises'
import {
  applyTerminalSnapshotWithGenerationCommit,
  completeTerminalReplayBarrierAfterWrites,
  handleTerminalStreamSubscribedEvent
} from './terminal-stream-commit'
import { createTerminalStreamResumeCursor, TerminalResumeState } from './terminal-stream-resume'

function createFakeTerminalDocumentController() {
  const posted: TerminalWebViewCommand[] = []
  const promises = createTerminalWebViewReadyPromises()
  const writes = createTerminalDocumentWrites((cmd) => posted.push(cmd), {
    coalesce: true,
    getGeneration: () => promises.currentGeneration()
  })
  const handle: TerminalWebViewHandle = {
    prepareForForegroundRecovery: vi.fn(),
    currentGeneration: () => promises.currentGeneration(),
    write: (data) => writes.write(data),
    ...writes.parseAck,
    init: (opts: TerminalInit) => {
      writes.clear()
      const generation = promises.armReady(opts.onCommitted)
      posted.push({
        type: 'init',
        generation,
        cols: opts.cols,
        rows: opts.rows,
        initialData: opts.initialData,
        frame: opts.frame
      })
      return generation
    },
    resize: (cols, rows, frame) => {
      writes.flushNow()
      posted.push({ type: 'resize', cols, rows, frame })
    },
    reflow: vi.fn(),
    clear: () => {
      promises.abortReady()
      writes.clear()
    },
    scrollToBottom: vi.fn(),
    fitDimensions: () => ({ cols: 80, rows: 24 }),
    measuredCellBox: () => null,
    resetZoom: vi.fn(),
    cancelSelect: vi.fn(),
    doSelectAll: vi.fn(),
    awaitReady: promises.awaitReady
  }

  return {
    posted,
    promises,
    writes,
    handle,
    resetReadiness: () => {
      promises.abortReady()
      writes.clear()
    }
  }
}

describe('terminal stream resume & replayEnd barrier wire contract', () => {
  it('advertises capabilities { terminalBinaryStream: 1, outputAck: 1, replayEnd: 1 } on rendered terminal.subscribe', () => {
    const doc = createFakeTerminalDocumentController()
    const ack = createTerminalOutputAck({
      client: { sendRequest: vi.fn(async () => ({ id: '1', ok: true as const, result: {} })) },
      capabilities: mobileNativeChatTerminalCapabilities(false),
      terminal: doc.handle,
      isCurrent: () => true
    })
    expect(ack.capabilities).toEqual({
      terminalBinaryStream: 1,
      outputAck: 1,
      replayEnd: 1
    })
  })

  it('handles 0-chunk empty replay: keeps catchingUp=true on subscribed and completes only after replayEnd metadata + write fence commit', () => {
    const state = new TerminalResumeState()
    state.save('pty-1', { streamToken: 'tok-prev', units: 42 })
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    coordinator.armIntent('pty-1', 'host\0wt', 'replay')

    const doc = createFakeTerminalDocumentController()
    const cursor = createTerminalStreamResumeCursor(state, 'pty-1', true)
    expect(cursor.params).toEqual({ resume: { streamToken: 'tok-prev', units: 42 } })
    expect(state.isCatchingUp('pty-1')).toBe(true)

    coordinator.bindStream('pty-1', 1, 7)
    expect(
      cursor.subscribed({
        type: 'subscribed',
        streamId: 7,
        resumed: true,
        replayEnd: true,
        replayedChunks: 0,
        replayPtySeq: 100,
        outputAck: true,
        streamToken: 'tok-next'
      })
    ).toBe(true)

    // Must NOT clear catchingUp or confirm recovery on `subscribed.resumed === true`!
    expect(state.isCatchingUp('pty-1')).toBe(true)
    expect(state.canResume('pty-1')).toBe(false)
    expect(coordinator.hasPendingIntents()).toBe(true)

    // Decode binary Opcode 12 (Metadata) replayEnd barrier frame.
    const delivered: unknown[] = []
    handleTerminalBinaryFrame(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Metadata,
        streamId: 7,
        seq: 1,
        payload: encodeTerminalStreamJson({ replayEnd: true, replayedUnits: 0, replayPtySeq: 100 })
      }),
      {
        terminalSnapshots: new Map(),
        unreadableFrames: new TerminalUnreadableFrameResets(),
        getListener: (id) => (id === 7 ? (evt) => delivered.push(evt) : undefined)
      }
    )
    expect(delivered).toEqual([
      {
        type: 'metadata',
        streamId: 7,
        replayEnd: true,
        replayedUnits: 0,
        replayPtySeq: 100
      }
    ])

    completeTerminalReplayBarrierAfterWrites({
      handle: 'pty-1',
      seq: 1,
      streamId: 7,
      replayedUnits: 0,
      covered: false,
      terminal: doc.handle,
      resume: cursor,
      recoveryCoordinator: coordinator,
      diagnostics: new MobileTerminalDiagnostics(),
      connState: 'connected',
      isStreamCurrent: () => true
    })

    // Fence posted to document, still awaiting `write-parsed` ack!
    expect(state.isCatchingUp('pty-1')).toBe(true)
    expect(coordinator.hasPendingIntents()).toBe(true)
    const fenceWrite = doc.posted.find(
      (cmd): cmd is Extract<TerminalWebViewCommand, { type: 'write' }> => cmd.type === 'write'
    )
    expect(fenceWrite?.ackId).toBeTypeOf('number')

    // Document confirms parse commit for that generation.
    doc.writes.ackParsed(fenceWrite!.ackId!, fenceWrite!.generation)

    expect(state.isCatchingUp('pty-1')).toBe(false)
    expect(state.canResume('pty-1')).toBe(true)
    expect(coordinator.hasPendingIntents()).toBe(false)

    cursor.stop(true)
    expect(state.take('pty-1')).toEqual({ streamToken: 'tok-next', units: 0 })
  })

  it('handles multi-chunk replay + live output immediately after replayEnd barrier in exact order', () => {
    const state = new TerminalResumeState()
    state.save('pty-1', { streamToken: 'tok-1', units: 10 })
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    coordinator.armIntent('pty-1', 'host\0wt', 'replay')
    const doc = createFakeTerminalDocumentController()
    const ack = createTerminalOutputAck({
      client: { sendRequest: vi.fn(async () => ({ id: '1', ok: true as const, result: {} })) },
      capabilities: { terminalBinaryStream: 1 },
      terminal: doc.handle,
      isCurrent: () => true
    })
    const cursor = createTerminalStreamResumeCursor(state, 'pty-1', true)

    const subscribed = {
      type: 'subscribed',
      streamId: 9,
      resumed: true,
      replayEnd: true,
      replayedChunks: 2,
      replayPtySeq: 55,
      outputAck: true,
      streamToken: 'tok-2'
    }
    ack.start(subscribed)
    coordinator.bindStream('pty-1', 1, 9)
    cursor.subscribed(subscribed)

    // Decode 2 replayed OpOutput frames, then OpMetadata(replayEnd), then 1 live OpOutput frame.
    const frames = [
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Output,
        streamId: 9,
        seq: 1,
        payload: encodeTerminalStreamText('hello ')
      }),
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Output,
        streamId: 9,
        seq: 2,
        payload: encodeTerminalStreamText('world\n')
      }),
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Metadata,
        streamId: 9,
        seq: 3,
        payload: encodeTerminalStreamJson({ replayEnd: true, replayedUnits: 12, replayPtySeq: 55 })
      }),
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Output,
        streamId: 9,
        seq: 4,
        payload: encodeTerminalStreamText('live!')
      })
    ]

    for (const raw of frames) {
      handleTerminalBinaryFrame(raw, {
        terminalSnapshots: new Map(),
        unreadableFrames: new TerminalUnreadableFrameResets(),
        getListener: () => (rawEvt) => {
          if (!rawEvt || typeof rawEvt !== 'object' || !('type' in rawEvt)) {
            return
          }
          if (rawEvt.type === 'data' && 'chunk' in rawEvt && typeof rawEvt.chunk === 'string') {
            cursor.output(rawEvt, true)
            writeTerminalStreamOutput({
              handle: 'pty-1',
              chunk: rawEvt.chunk,
              terminal: doc.handle,
              initialized: true,
              settle: ack.owe(rawEvt),
              onParseSettled: (status) => {
                if (status === 'aborted') {
                  cursor.invalidate()
                }
              }
            })
          } else if (
            rawEvt.type === 'metadata' &&
            'replayEnd' in rawEvt &&
            rawEvt.replayEnd === true
          ) {
            completeTerminalReplayBarrierAfterWrites({
              handle: 'pty-1',
              seq: 1,
              streamId: 'streamId' in rawEvt ? rawEvt.streamId : undefined,
              replayedUnits:
                'replayedUnits' in rawEvt && typeof rawEvt.replayedUnits === 'number'
                  ? rawEvt.replayedUnits
                  : 0,
              covered: false,
              terminal: doc.handle,
              resume: cursor,
              recoveryCoordinator: coordinator,
              diagnostics: new MobileTerminalDiagnostics(),
              isStreamCurrent: () => true
            })
          }
        }
      })
    }

    // Replayed writes + fence haven't been acked by document yet -> still catching up!
    expect(state.isCatchingUp('pty-1')).toBe(true)
    expect(coordinator.hasPendingIntents()).toBe(true)

    const postedWrites = doc.posted.filter(
      (cmd): cmd is Extract<TerminalWebViewCommand, { type: 'write' }> => cmd.type === 'write'
    )
    expect(postedWrites.map((w) => w.data)).toEqual(['hello ', 'world\n', ''])

    // Ack replayed chunks and fence in order; catchingUp clears strictly once the fence commits!
    doc.writes.ackParsed(postedWrites[0]!.ackId!, postedWrites[0]!.generation)
    expect(state.isCatchingUp('pty-1')).toBe(true)
    doc.writes.ackParsed(postedWrites[1]!.ackId!, postedWrites[1]!.generation)
    expect(state.isCatchingUp('pty-1')).toBe(true)
    doc.writes.ackParsed(postedWrites[2]!.ackId!, postedWrites[2]!.generation)
    expect(state.isCatchingUp('pty-1')).toBe(false)
    expect(coordinator.hasPendingIntents()).toBe(false)

    // Flush & ack live chunk after barrier; saved cursor includes replayed (12) + live (5) = 17 units.
    doc.writes.flushNow()
    const allWrites = doc.posted.filter(
      (cmd): cmd is Extract<TerminalWebViewCommand, { type: 'write' }> => cmd.type === 'write'
    )
    for (const w of allWrites) {
      if (w.ackId !== undefined) {
        doc.writes.ackParsed(w.ackId, w.generation)
      }
    }
    cursor.stop(true)
    expect(state.take('pty-1')).toEqual({ streamToken: 'tok-2', units: 17 })
  })

  it('refuses to complete replay or save cursor if socket drops before replayEnd barrier, and handles covered Native Chat replayEnd', () => {
    const state = new TerminalResumeState()
    state.save('pty-drop', { streamToken: 'tok-a', units: 5 })
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    coordinator.armIntent('pty-drop', 'host\0wt', 'replay')

    const cursor = createTerminalStreamResumeCursor(state, 'pty-drop', true)
    coordinator.bindStream('pty-drop', 1, 11)
    cursor.subscribed({
      type: 'subscribed',
      streamId: 11,
      resumed: true,
      replayEnd: true,
      outputAck: true,
      streamToken: 'tok-b'
    })
    cursor.output({ type: 'data', streamId: 11, chunk: 'partial' }, true)

    // Socket drops before replayEnd metadata arrives!
    cursor.ended('end')
    coordinator.onStreamEndedBeforeCommit('pty-drop', state)
    cursor.stop(true)

    expect(state.take('pty-drop')).toBeNull()
    expect(coordinator.getIntent('pty-drop')?.bufferMode).toBe('full-snapshot')

    // Covered Native Chat stream receives replayEnd metadata -> clears catchingUp cleanly.
    state.save('pty-covered', { streamToken: 'tok-cov-1', units: 3 })
    const coveredCursor = createTerminalStreamResumeCursor(state, 'pty-covered', true)
    coveredCursor.subscribed({
      type: 'subscribed',
      streamId: 12,
      resumed: true,
      replayEnd: true,
      outputAck: true,
      streamToken: 'tok-cov-2'
    })
    expect(state.isCatchingUp('pty-covered')).toBe(true)
    completeTerminalReplayBarrierAfterWrites({
      handle: 'pty-covered',
      seq: 1,
      streamId: 12,
      replayedUnits: 0,
      covered: true,
      terminal: undefined,
      resume: coveredCursor,
      diagnostics: new MobileTerminalDiagnostics(),
      isStreamCurrent: () => true
    })
    expect(state.isCatchingUp('pty-covered')).toBe(false)
  })

  it('distinguishes committed vs aborted writes on resetReadiness and fences snapshotApplied on exact init generation ready', () => {
    const state = new TerminalResumeState()
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    coordinator.armIntent('pty-snap', 'host\0wt', 'full-snapshot')
    const doc = createFakeTerminalDocumentController()

    // 1. Verify writeCoalescer settles credit callback on clear(), while reporting status='aborted'.
    const statuses: TerminalWriteParseStatus[] = []
    let creditSettled = 0
    doc.handle.writeWithParseAck!('aborted-chunk', (status) => {
      creditSettled += 1
      statuses.push(status!)
    })
    doc.resetReadiness()
    expect(creditSettled).toBe(1)
    expect(statuses).toEqual(['aborted'])

    // 2. Snapshot init generation 1 dispatched -> renderer dies before ready -> late gen 1 ready ignored -> gen 3 commits!
    const cursor = createTerminalStreamResumeCursor(state, 'pty-snap', true)
    cursor.subscribed({
      type: 'subscribed',
      streamId: 21,
      resumed: false,
      outputAck: true,
      streamToken: 'tok-snap'
    })
    coordinator.bindStream('pty-snap', 1, 21)
    state.setCatchingUp('pty-snap', true)

    let abortedCount = 0
    let committedCount = 0
    const gen1 = applyTerminalSnapshotWithGenerationCommit({
      handle: 'pty-snap',
      seq: 1,
      streamId: 21,
      cols: 80,
      rows: 24,
      initialData: 'first snapshot',
      preserveScroll: true,
      frame: { width: 320, height: 480 },
      ref: doc.handle,
      resume: cursor,
      recoveryCoordinator: coordinator,
      diagnostics: new MobileTerminalDiagnostics(),
      isStreamCurrent: () => true,
      onCommitted: () => {
        committedCount += 1
      },
      onAborted: () => {
        abortedCount += 1
      }
    })

    // Immediately after ref.init(): NOT committed, still catching up, recovery still pending!
    expect(committedCount).toBe(0)
    expect(state.isCatchingUp('pty-snap')).toBe(true)
    expect(state.canResume('pty-snap')).toBe(false)
    expect(coordinator.hasPendingIntents()).toBe(true)

    // Geometry-only resize ready (no generation) must NOT commit init!
    expect(doc.promises.resolveReady(undefined)).toBe(false)
    expect(committedCount).toBe(0)

    // Renderer crashes/resets before gen1 commits!
    doc.resetReadiness()
    expect(abortedCount).toBe(1)
    expect(committedCount).toBe(0)
    expect(coordinator.hasPendingIntents()).toBe(true)

    // Late stale ready for gen1 arrives across bridge -> IGNORED!
    expect(doc.promises.resolveReady(gen1)).toBe(false)
    expect(committedCount).toBe(0)

    // Fresh snapshot after reload dispatches generation G2; live chunk arrives before G2 ready!
    const gen2 = applyTerminalSnapshotWithGenerationCommit({
      handle: 'pty-snap',
      seq: 2,
      streamId: 21,
      cols: 80,
      rows: 24,
      initialData: 'second snapshot',
      preserveScroll: true,
      frame: { width: 320, height: 480 },
      ref: doc.handle,
      resume: cursor,
      recoveryCoordinator: coordinator,
      diagnostics: new MobileTerminalDiagnostics(),
      isStreamCurrent: () => true,
      onCommitted: () => {
        committedCount += 1
      }
    })
    expect(gen2).toBeGreaterThan(gen1)
    cursor.output({ type: 'data', streamId: 21, chunk: 'post-snap' }, true)

    // Stale ready for gen1 still ignored while waiting for gen2!
    expect(doc.promises.resolveReady(gen1)).toBe(false)
    expect(committedCount).toBe(0)

    // Exact generation gen2 ready arrives -> commits snapshot, clears catchingUp, completes recovery!
    expect(doc.promises.resolveReady(gen2)).toBe(true)
    expect(committedCount).toBe(1)
    expect(state.isCatchingUp('pty-snap')).toBe(false)
    expect(state.canResume('pty-snap')).toBe(true)
    expect(coordinator.hasPendingIntents()).toBe(false)

    cursor.stop(true)
    expect(state.take('pty-snap')).toEqual({
      streamToken: 'tok-snap',
      units: 'post-snap'.length
    })
  })

  it('escalates foreground recovery to full-snapshot when a legacy host replies resumed=true without replayEnd', () => {
    const state = new TerminalResumeState()
    state.save('pty-legacy', { streamToken: 'tok-old', units: 20 })
    const coordinator = new TerminalForegroundRecoveryCoordinator()
    coordinator.armIntent('pty-legacy', 'host\0wt', 'replay')
    const cursor = createTerminalStreamResumeCursor(state, 'pty-legacy', true)

    const scheduled: Array<() => void> = []
    const unsubscribed: string[] = []
    const resubscribed: string[] = []

    handleTerminalStreamSubscribedEvent({
      handle: 'pty-legacy',
      seq: 1,
      data: {
        type: 'subscribed',
        streamId: 33,
        resumed: true,
        outputAck: true,
        streamToken: 'tok-legacy-2'
      },
      resume: cursor,
      terminalResume: state,
      recoveryCoordinator: coordinator,
      initializedHandles: new Set(),
      adoptDisplayMode: () => {},
      markNativeChatInputLeaseReady: () => {},
      getTerminalRef: () => undefined,
      scheduleDelayedAction: (fn) => scheduled.push(fn),
      unsubscribeTerminal: (h) => unsubscribed.push(h),
      subscribeToTerminal: (h) => resubscribed.push(h),
      isStreamCurrent: () => true,
      onSnapshotStreamId: () => {}
    })

    expect(coordinator.getIntent('pty-legacy')?.bufferMode).toBe('full-snapshot')
    expect(scheduled).toHaveLength(1)
    scheduled[0]!()
    expect(unsubscribed).toEqual(['pty-legacy'])
    expect(resubscribed).toEqual(['pty-legacy'])
    expect(state.hasPosition('pty-legacy')).toBe(false)
  })
})
