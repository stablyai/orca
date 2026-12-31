import { assert, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'

const grid = { cols: 80, rows: 24 }
const partial = 'prompt\r\n> \x1b[?'

function createRuntime() {
  const runtime = new OrcaRuntimeService()
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid
  })
  return runtime
}

async function replay(
  snapshot: { data: string; pendingEscapeTailAnsi?: string } | null,
  suffix: string
) {
  assert(snapshot)
  const restored = new HeadlessEmulator(grid)
  try {
    await restored.write(snapshot.data)
    await restored.write(snapshot.pendingEscapeTailAnsi ?? '')
    await restored.write(suffix)
    return restored
      .getVisibleLines()
      .map((line) => line.trimEnd())
      .filter(Boolean)
  } finally {
    restored.dispose()
  }
}

it('does not trust the surviving prompt when a write lost the rest of the screen', async () => {
  const runtime = createRuntime()
  const id = 'pty-snapshot'
  try {
    const { ingestion, screens } = runtime.parts
    ingestion.onPtyData(id, '$ ', 1)
    const model = screens.headlessTerminals.get(id)
    assert(model)
    await model.writeChain
    assert(screens.terminalScreens.caughtUpModel(id))
    model.emulator.responderParser.registerCsiHandler({ final: 'm' }, () => {
      throw new Error('failed SGR')
    })
    ingestion.onPtyData(id, '\x1b[mConfirm action?', 2)
    ingestion.onPtyData(id, ' ', 3)
    await model.writeChain
    expect(screens.terminalScreens.caughtUpModel(id)).toBeNull()
    expect(await screens.serializeMainTerminalBuffer(id)).toBeNull()
  } finally {
    await runtime.parts.exits.onPtyExit(id, 0)
  }
})

it('restores a screen and live suffix without repainting a consumed escape continuation', async () => {
  const runtime = createRuntime()
  const continuation = '1002h\x1b[>4;2m'
  try {
    runtime.parts.ingestion.onPtyData('pty-snapshot', partial, 1)
    const pending = runtime.parts.screens.serializeHiddenOutputRecoveryBuffer('pty-snapshot')
    queueMicrotask(() => runtime.parts.ingestion.onPtyData('pty-snapshot', continuation, 2))
    const snapshot = await pending
    expect(await replay(snapshot, (partial + continuation).slice(snapshot?.seq))).toEqual([
      'prompt',
      '>'
    ])
  } finally {
    await runtime.parts.exits.onPtyExit('pty-snapshot', 0)
  }
})

it.each([false, true])(
  'preserves seeded parser state through replay and live output (reset=%s)',
  async (reset) => {
    const runtime = createRuntime()
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => grid,
      hasRendererSerializer: () => true,
      serializeBuffer: async () => ({ data: 'prompt\r\n> ', ...grid, seq: 13 })
    })
    try {
      runtime.parts.ingestion.onPtyData('pty-seed', partial, 1)
      let snapshot = await runtime.parts.screens.serializeHiddenOutputRecoveryBuffer('pty-seed')
      expect(snapshot?.seq).toBe(13)
      if (reset) {
        await runtime.parts.screens.resetHeadlessTerminalInputModes('pty-seed')
        snapshot = await runtime.parts.screens.serializeHiddenOutputRecoveryBuffer('pty-seed')
      }
      const continuation = reset ? 'hello' : '1002h'
      const expected = reset ? ['prompt', '> hello'] : ['prompt', '>']
      expect(await replay(snapshot, continuation)).toEqual(expected)

      runtime.parts.ingestion.onPtyData('pty-seed', continuation, 2)
      const live = await runtime.parts.screens.serializeHiddenOutputRecoveryBuffer('pty-seed')
      expect(await replay(live, '')).toEqual(expected)
    } finally {
      await runtime.parts.exits.onPtyExit('pty-seed', 0)
    }
  }
)
it('resolves exact continued provider snapshotSeq even while live output advances during reattach', async () => {
  const runtime = createRuntime()
  const ptyId = 'pty-reattach-stream'
  try {
    // Before initialization, a continued attach cannot translate providerSequence without an established offset.
    expect(
      runtime.parts.screens.resolveProviderSnapshotSequence(ptyId, {
        value: 50,
        generation: 'continued'
      })
    ).toBeUndefined()

    // Establish provider offset via initial spawn at runtime sequence 10.
    runtime.parts.ingestion.onPtyData(ptyId, '0123456789', 1)
    runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
      ptyId,
      { value: 0, generation: 'reset' },
      10
    )
    expect(
      runtime.parts.screens.resolveProviderSnapshotSequence(ptyId, {
        value: 0,
        generation: 'reset'
      })
    ).toBeUndefined()

    // Live output advances during reattach (20 chars before snapshot, 10 more after snapshot).
    runtime.parts.ingestion.onPtyData(ptyId, 'a'.repeat(30), 2)
    expect(runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(40)
    expect(
      runtime.parts.screens.resolveProviderSnapshotSequence(ptyId, {
        value: 20,
        generation: 'continued'
      })
    ).toBe(30)
    // A re-snapshot that painted past the attach point moves the cut to where its paint ends.
    expect(
      runtime.parts.screens.resolveProviderSnapshotSequence(ptyId, {
        value: 20,
        snapshotValue: 25,
        generation: 'continued'
      })
    ).toBe(35)

    // A dropped connection caps the attach point at the loss; the painted lead still sits past it.
    runtime.parts.recovery.notePtyEndpointLoss(ptyId, 1)
    expect(
      runtime.parts.screens.resolveProviderSnapshotSequence(ptyId, {
        value: 80,
        snapshotValue: 85,
        generation: 'continued',
        connection: 2
      })
    ).toBe(45)
  } finally {
    await runtime.parts.exits.onPtyExit(ptyId, 0)
  }
})

// It subscribes to color schemes, asks for that and for its status, then for the cursor in a form with a backspace inside.
const printed =
  'first\r\nsecond\r\n\x1b[?2031h\x1b[?2031$p\x1b]7501;?\x07thix\x1b[0\b6nrd\r\nfourth'
const early = 'second\r\n\x1b[?'
const rest = printed.slice('first\r\n'.length + early.length)
const bell = rest.indexOf('\x07')
const lines = ['first', 'second', 'third', 'fourth']
const answers = ['\x1b[?2031;1$y', expect.stringContaining(']7501;'), expect.stringMatching(/R$/)]

async function captureDaemon(seq: number, size: typeof grid) {
  const daemon = new HeadlessEmulator(size)
  try {
    await daemon.write(printed.slice(0, seq))
    const { rehydrateSequences, snapshotAnsi, pendingEscapeTailAnsi } = daemon.getSnapshot()
    return {
      data: rehydrateSequences + snapshotAnsi,
      pendingEscapeTailAnsi,
      ...size,
      seq,
      source: 'headless' as const
    }
  } finally {
    daemon.dispose()
  }
}

/** A program that printed `early` before the attach that brings `first` was answered. The daemon's
 *  captures reach `captured`, one after the other; none is left when it can't answer. */
async function reattachBusy(
  captured: number[],
  received: string[],
  attached = grid,
  now = attached
) {
  const runtime = createRuntime()
  const id = 'pty-reattach-busy'
  const { ingestion, ptyHost, screens, views } = runtime.parts
  const replies: string[] = []
  // Main learns any other size than the usual one only from the attach.
  let known = attached === grid ? attached : null
  ptyHost.setPtyController({
    ...ptyHost.ptyController!,
    write: (_ptyId, data) => replies.push(data) > 0,
    getSize: () => known,
    canProvideAuthoritativeBufferSnapshot: () => true,
    serializeProviderBuffer: async () => {
      const seq = captured.shift()
      return seq === undefined ? null : captureDaemon(seq, now)
    }
  })
  vi.spyOn(views, 'shouldAnswerQueriesForLiveChunk').mockReturnValue(true)
  ingestion.onPtyData(id, early, 1)
  screens.synchronizePtyOutputSequenceFromProvider(id, { value: 7, generation: 'continued' }, 0)
  screens.seedHeadlessTerminal(id, 'first\r\n', attached)
  known = now
  if (now === attached) {
    // As a window's pane does once it has attached.
    screens.reflowHeadlessTerminalToPtyGrid(id, now.cols, now.rows)
  } else {
    screens.resizeHeadlessTerminalToPtyGrid(id, now.cols, now.rows)
  }
  received.forEach((data, index) => ingestion.onPtyData(id, data, index + 2))
  await vi.waitFor(() => expect(screens.isHydrating(id)).toBe(false))
  return { runtime, id, replies }
}

it.each([
  { taken: 'in the middle of a batch', captured: [printed.indexOf('rd\r')], received: [rest] },
  { taken: 'inside an escape sequence', captured: [printed.indexOf('6n')], received: [] },
  { taken: 'inside one of a batch', captured: [printed.indexOf('6n')], received: [rest] },
  { taken: 'ahead of the stream', captured: [printed.length], received: [rest.slice(0, -3)] },
  {
    // The daemon sends the BEL that ends a query in a chunk of its own.
    taken: 'after a query cut in two',
    captured: [printed.length],
    received: [rest.slice(0, bell), rest.slice(bell)]
  },
  { taken: 'too early, for another reader', captured: [7, printed.length], received: [rest] }
])(
  'completes a reattached screen, each line and answer once, from a snapshot taken $taken',
  async ({ captured, received }) => {
    const { runtime, id, replies } = await reattachBusy(captured, received)
    try {
      const saved = await runtime.parts.screens.serializeMainTerminalBuffer(id)
      expect(await replay(saved, printed.slice(saved?.seq))).toEqual(lines)
      expect(replies).toEqual(received.length ? answers : [])
    } finally {
      await runtime.parts.exits.onPtyExit(id, 0)
    }
  }
)

it.each([
  { size: 'main learns from the attach', attached: { cols: 100, rows: 30 }, now: undefined },
  { size: 'changes meanwhile', attached: { cols: 10, rows: 3 }, now: { cols: 10, rows: 4 } }
])('reads every row of a reattached screen whose size $size', async ({ attached, now }) => {
  const { runtime, id } = await reattachBusy([printed.length], [rest], attached, now)
  try {
    expect(runtime.parts.screens.terminalScreens.readRuled(id)?.lines).toEqual(lines)
  } finally {
    await runtime.parts.exits.onPtyExit(id, 0)
  }
})

it('completes a reattached screen at the next attach when the daemon could not answer the first', async () => {
  const captured: number[] = []
  const { runtime, id } = await reattachBusy(captured, [rest])
  const { screens } = runtime.parts
  try {
    expect(screens.terminalScreens.wholeModel(id)).toBeNull()
    captured.push(printed.length)
    screens.seedHeadlessTerminal(id, 'first\r\n', grid)
    await vi.waitFor(() => expect(screens.isHydrating(id)).toBe(false))
    expect(screens.terminalScreens.readRuled(id)?.lines).toEqual(lines)
  } finally {
    await runtime.parts.exits.onPtyExit(id, 0)
  }
})
