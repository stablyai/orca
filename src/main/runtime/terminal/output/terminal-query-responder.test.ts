/** Verify emulator reply parity, per-chunk ownership, replay silence and capture races. */
import { afterEach, describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import { _resetTerminalModelQueryAuthorityForTest } from './terminal-model-query-authority'
import {
  _resetTerminalViewAttributesForTest,
  setTerminalViewAttributes
} from '../view/terminal-view-attribute-store'
import type {
  TerminalViewAttributes,
  TerminalViewRgb
} from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'

const QUERY_BATCH = '\x1b[c\x1b]11;?\x07\x1b[?996n'

const settingsState = {
  terminalMainSideEffectAuthority: true as boolean,
  terminalHiddenDeliveryGate: true as boolean,
  terminalModelQueryAuthority: true as boolean
}

const store = partialRuntimeStore({
  getRepo: () => undefined,
  getRepos: () => [],
  addRepo: () => {},
  updateRepo: () => undefined as never,
  getAllWorktreeMeta: () => ({}),
  getWorktreeMeta: () => undefined,
  setWorktreeMeta: () => undefined as never,
  setWorktreeMetaBatch: () => [],
  removeWorktreeMeta: () => {},
  getRetiredWorktreeNameRegistry: () => ({ exhaustedTiers: 0, names: [] }),
  addRetiredWorktreeName: () => {},
  mergeRetiredWorktreeNames: () => false,
  getGitHubCache: () => ({ pr: {}, issue: {} }) as never,
  getSettings: () => ({
    workspaceDir: '/tmp/workspaces',
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: 'none',
    branchPrefixCustom: '',
    terminalMainSideEffectAuthority: settingsState.terminalMainSideEffectAuthority,
    terminalHiddenDeliveryGate: settingsState.terminalHiddenDeliveryGate,
    terminalModelQueryAuthority: settingsState.terminalModelQueryAuthority
  })
})

type RendererBufferStub = { data: string; cols: number; rows: number }

function createResponderRuntime(opts: { rendererBuffer?: RendererBufferStub } = {}) {
  const runtime = new OrcaRuntimeService(store)
  const replies: { ptyId: string; data: string }[] = []
  const inputKinds: TerminalInputKind[] = []
  runtime.parts.ptyHost.setPtyController({
    write: (ptyId, data, inputKind) => {
      replies.push({ ptyId, data })
      inputKinds.push(inputKind)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 }),
    resize: () => true,
    ...(opts.rendererBuffer
      ? {
          hasRendererSerializer: () => true,
          serializeBuffer: async () => opts.rendererBuffer ?? null
        }
      : {})
  })
  return { runtime, replies, inputKinds }
}

/** Awaits the per-PTY emulator writeChain so queued chunk links (and the
 *  replies they forward) have settled. */
async function settle(runtime: OrcaRuntimeService, ptyId: string): Promise<void> {
  await runtime.parts.screens.serializeMainTerminalBuffer(ptyId)
}

/** Renderer-pushed attribute snapshot with distinct, pinned slot values so
 *  reply fixtures cannot pass by coincidence. */
function viewAttributes(overrides: Partial<TerminalViewAttributes> = {}): TerminalViewAttributes {
  const ansi = Array.from(
    { length: 256 },
    (_, i) => [i, (i * 2) % 256, (i * 3) % 256] as TerminalViewRgb
  )
  ansi[1] = [0xcc, 0x00, 0x00]
  return {
    foreground: [0xd0, 0xd0, 0xd0],
    background: [0x1e, 0x1e, 0x2e],
    cursor: [0xff, 0x99, 0x00],
    ansi,
    colorSchemeMode: 'dark',
    cursorStyle: 'bar',
    cursorBlink: true,
    ...overrides
  }
}

afterEach(() => {
  _resetHiddenRendererPtyDeliveryGateForTest()
  _resetTerminalModelQueryAuthorityForTest()
  _resetTerminalViewAttributesForTest()
  settingsState.terminalMainSideEffectAuthority = true
  settingsState.terminalHiddenDeliveryGate = true
  settingsState.terminalModelQueryAuthority = true
})

describe('reply ownership matrix', () => {
  it('yields until every remote view subscriber releases, including repeated release', async () => {
    const { runtime, replies } = createResponderRuntime()
    setTerminalViewAttributes(viewAttributes())
    markHiddenRendererPty('pty-r')
    const releaseA = runtime.parts.views.registerRemoteTerminalViewSubscriber('pty-r')
    const releaseB = runtime.parts.views.registerRemoteTerminalViewSubscriber('pty-r')
    expect(runtime.parts.views.hasRemoteTerminalViewSubscriber('pty-r')).toBe(true)

    runtime.parts.ingestion.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies).toEqual([])

    releaseA()
    releaseA()
    expect(runtime.parts.views.hasRemoteTerminalViewSubscriber('pty-r')).toBe(true)
    runtime.parts.ingestion.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies).toEqual([])

    releaseB()
    expect(runtime.parts.views.hasRemoteTerminalViewSubscriber('pty-r')).toBe(false)
    runtime.parts.ingestion.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?1;2c',
      '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\',
      '\x1b[?997;1n'
    ])
  })
})

describe('main-side replay guard', () => {
  it('never answers queries embedded in a seeded snapshot, then answers live bytes', async () => {
    const { runtime, replies } = createResponderRuntime()
    setTerminalViewAttributes(viewAttributes())
    markHiddenRendererPty('pty-seed')

    runtime.parts.screens.seedHeadlessTerminal('pty-seed', `restored prompt${QUERY_BATCH}`)
    await settle(runtime, 'pty-seed')
    expect(replies).toEqual([])

    runtime.parts.ingestion.onPtyData('pty-seed', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-seed')
    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?1;2c',
      '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\',
      '\x1b[?997;1n'
    ])
  })
})

describe('kitty flag re-seed parity', () => {
  it('answers ?u with the persisted snapshot flags after a re-seed, silently applied', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-kitty')

    // Warm-reattach kitty flags seed state and must emit no replies.
    runtime.parts.screens.seedHeadlessTerminal('pty-kitty', 'restored prompt', undefined, {
      kittyKeyboardFlags: 5
    })
    await settle(runtime, 'pty-kitty')
    expect(replies).toEqual([])

    runtime.parts.ingestion.onPtyData('pty-kitty', '\x1b[?u', Date.now())
    await settle(runtime, 'pty-kitty')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?5u'])
  })
})

describe('stale writeChain links after dispose', () => {
  const DA1 = '\x1b[c'

  it('never injects a stale reply into a successor PTY reusing the session id', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-reuse')

    // Daemon respawns reuse session ids: dispose with the flagged link still
    // queued, then re-create the same id before the link runs.
    runtime.parts.ingestion.onPtyData('pty-reuse', DA1, Date.now())
    runtime.parts.exits.onPtyExit('pty-reuse', 0)
    runtime.parts.ingestion.onPtyData('pty-reuse', 'fresh shell banner', Date.now())
    await settle(runtime, 'pty-reuse')

    expect(replies).toEqual([])
  })
})

describe('per-PTY OSC color SET layering', () => {
  it('layers an OSC 4 SET over the pushed base, isolated per PTY', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-a')
    markHiddenRendererPty('pty-b')
    setTerminalViewAttributes(viewAttributes())

    runtime.parts.ingestion.onPtyData(
      'pty-a',
      '\x1b]4;1;rgb:00/ff/00\x07\x1b]4;1;?\x07',
      Date.now()
    )
    runtime.parts.ingestion.onPtyData('pty-b', '\x1b]4;1;?\x07', Date.now())
    await settle(runtime, 'pty-a')
    await settle(runtime, 'pty-b')

    expect(replies).toEqual([
      { ptyId: 'pty-a', data: '\x1b]4;1;rgb:0000/ffff/0000\x1b\\' },
      { ptyId: 'pty-b', data: '\x1b]4;1;rgb:cccc/0000/0000\x1b\\' }
    ])
  })

  it('tracks SET mutations parsed from a seed without replying, like renderer replay', async () => {
    // Restored OSC SETs update theme state like visible xterm, while replay remains silent.
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-seedset')
    setTerminalViewAttributes(viewAttributes())

    runtime.parts.screens.seedHeadlessTerminal(
      'pty-seedset',
      'restored\x1b]4;1;#00ff00\x07\x1b]4;1;?\x07'
    )
    await settle(runtime, 'pty-seedset')
    expect(replies).toEqual([])

    runtime.parts.ingestion.onPtyData('pty-seedset', '\x1b]4;1;?\x07', Date.now())
    await settle(runtime, 'pty-seedset')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]4;1;rgb:0000/ffff/0000\x1b\\'])
  })

  it('clears per-PTY overrides when a new push lands (theme apply parity)', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-clear')
    setTerminalViewAttributes(viewAttributes())

    runtime.parts.ingestion.onPtyData('pty-clear', '\x1b]11;#ffffff\x07', Date.now())
    await settle(runtime, 'pty-clear')

    // Changed theme pushes reset OSC SET overlays like visible xterm ThemeService._setTheme.
    setTerminalViewAttributes(viewAttributes({ background: [0x10, 0x20, 0x30] }))
    runtime.parts.ingestion.onPtyData('pty-clear', '\x1b]11;?\x07', Date.now())
    await settle(runtime, 'pty-clear')

    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]11;rgb:1010/2020/3030\x1b\\'])
  })
})

describe('restore color state (#58726)', () => {
  // A fixed ingest time; nothing here depends on the clock.
  const RESTORE_AT = 1_000
  it('reports the sets and resets the program made since the last theme push, in order', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-restore')
    setTerminalViewAttributes(viewAttributes())
    runtime.parts.ingestion.onPtyData(
      'pty-restore',
      '\x1b]11;#204060\x07\x1b]4;1;#00ff00\x07\x1b]4;2;#0000ff\x07\x1b]12;#ffffff\x07',
      RESTORE_AT
    )
    runtime.parts.ingestion.onPtyData(
      'pty-restore',
      '\x1b]11;#406020\x07\x1b]104\x07\x1b]4;3;#123456\x07\x1b]112\x07',
      RESTORE_AT
    )
    await settle(runtime, 'pty-restore')

    // The renderer replays this onto a pane that still holds 4;1, 4;2 and 12 from before it hid.
    expect(
      runtime.parts.screens.readHeadlessTerminalColorState(
        'pty-restore',
        runtime.parts.output.getPtyOutputSequence('pty-restore')
      )
    ).toEqual({
      ansiReset: true,
      ansi: [[3, [0x12, 0x34, 0x56]]],
      special: [
        ['background', [0x40, 0x60, 0x20]],
        ['cursor', null]
      ]
    })
  })

  it('reports nothing while the model still has bytes the pane may have painted unparsed', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-lag')
    setTerminalViewAttributes(viewAttributes())
    runtime.parts.ingestion.onPtyData('pty-lag', '\x1b]11;#204060\x07', RESTORE_AT)
    await settle(runtime, 'pty-lag')
    // The pane may already show this newer color; replaying the older one would overwrite it.
    runtime.parts.ingestion.onPtyData('pty-lag', '\x1b]11;#406020\x07', RESTORE_AT)

    expect(
      runtime.parts.screens.readHeadlessTerminalColorState(
        'pty-lag',
        runtime.parts.output.getPtyOutputSequence('pty-lag')
      )
    ).toBeUndefined()
  })
})
