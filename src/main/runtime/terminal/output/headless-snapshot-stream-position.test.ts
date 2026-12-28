import { assert, expect, it } from 'vitest'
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

it.each([true, false])(
  'restores the live host paste mode on a reused terminal (enabled=%s)',
  async (enabled) => {
    const runtime = createRuntime()
    const restored = new HeadlessEmulator(grid)
    try {
      await restored.write(enabled ? '\x1b[?2004l' : '\x1b[?2004h')
      runtime.parts.ingestion.onPtyData(
        'pty-paste',
        enabled ? '\x1b[?2004hprompt' : '\x1b[?2004lprompt',
        1
      )
      const snapshot = await runtime.parts.screens.serializeHiddenOutputRecoveryBuffer('pty-paste')
      assert(snapshot)
      await restored.write(snapshot.data)
      expect(restored.getSnapshot().modes.bracketedPaste).toBe(enabled)
    } finally {
      restored.dispose()
      await runtime.parts.exits.onPtyExit('pty-paste', 0)
    }
  }
)

it('clears stale bracketed paste even when the host has no screen image', async () => {
  const runtime = createRuntime()
  const restored = new HeadlessEmulator(grid)
  const id = 'pty-paste-blank'
  try {
    await restored.write('retained\x1b[?2004h')
    runtime.parts.ingestion.onPtyData(id, '\x1b[?2004l', 1)
    const snapshot = await runtime.parts.screens.serializeHiddenOutputRecoveryBuffer(id)
    assert(snapshot)
    expect(snapshot.data).toBe('\x1b[?2004l')
    expect(await runtime.parts.screens.serializeTerminalBuffer(id)).toBeNull()
    await restored.write(snapshot.data)
    expect(restored.getSnapshot().modes.bracketedPaste).toBe(false)
    expect(restored.getVisibleLines()[0].trimEnd()).toBe('retained')
  } finally {
    restored.dispose()
    await runtime.parts.exits.onPtyExit(id, 0)
  }
})

it('restores disabled paste mode when replay skips the alternate frame', async () => {
  const runtime = createRuntime()
  const restored = new HeadlessEmulator(grid)
  try {
    await restored.write('\x1b[?2004h')
    runtime.parts.ingestion.onPtyData('pty-paste-alt', '\x1b[?1049h\x1b[?2004lframe', 1)
    const snapshot =
      await runtime.parts.screens.serializeHiddenOutputRecoveryBuffer('pty-paste-alt')
    assert(snapshot?.frameRestoreAnsi)
    await restored.write(snapshot.frameRestoreAnsi)
    expect(restored.getSnapshot().modes.bracketedPaste).toBe(false)
  } finally {
    restored.dispose()
    await runtime.parts.exits.onPtyExit('pty-paste-alt', 0)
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
