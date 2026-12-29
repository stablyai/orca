import { assert, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'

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

it('completes a reattached screen from the daemon without repeating output its snapshot holds', async () => {
  const runtime = createRuntime()
  const id = 'pty-reattach-busy'
  const { ingestion, ptyHost, screens } = runtime.parts
  const snapshot = Promise.withResolvers<PtyProviderBufferSnapshot>()
  try {
    ptyHost.setPtyController({
      ...ptyHost.ptyController!,
      canProvideAuthoritativeBufferSnapshot: () => true,
      serializeProviderBuffer: () => snapshot.promise
    })
    // The program printed on before the attach that brings `first` was answered.
    ingestion.onPtyData(id, 'second\r\n', 1)
    screens.synchronizePtyOutputSequenceFromProvider(id, { value: 7, generation: 'continued' }, 0)
    screens.seedHeadlessTerminal(id, 'first\r\n', grid)
    // One batch of daemon output, with the snapshot taken in the middle of it.
    ingestion.onPtyData(id, 'third\r\nfourth', 2)
    snapshot.resolve({ data: 'first\r\nsecond\r\nthird', ...grid, seq: 20, source: 'headless' })
    await screens.headlessTerminals.get(id)?.writeChain
    const rows = screens.terminalScreens.caughtUpModel(id)?.emulator.getVisibleLines() ?? []
    expect(rows.map((row) => row.trimEnd()).filter(Boolean)).toEqual([
      'first',
      'second',
      'third',
      'fourth'
    ])
  } finally {
    await runtime.parts.exits.onPtyExit(id, 0)
  }
})
