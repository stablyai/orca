import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'
import type { PtyCallbacks, PtyTransport } from '../../pty-transport/pty-transport-types'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  takeOwnershipHeldInput
} from '@/runtime/window-ownership/pty-ownership-release-hold'
import {
  beginDeferredSplitPaneHandoff,
  claimDeferredSplitPaneHandoff,
  deferredSplitPaneConnectionInput,
  discardDeferredSplitPaneHandoffForKey,
  releaseDeferredSplitPaneHandoff
} from '../../layout/split/deferred-split-pane-handoff'
import {
  splitAtWaitingPaste,
  type PtyPreconnectInputEntry
} from '../../pty-transport/input/pty-preconnect-input-buffer'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import { withEarlyPasteQueue } from './early-paste-queue'
import {
  TERMINAL_PASTE_DIRECT_MAX_BYTES,
  TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS
} from './terminal-paste-limits'
import { pasteTextIntoTerminalPane } from './terminal-pane-paste-dispatch'

const PTY_ID = 'remote:env-1:pty-1'

function createPaneFixture(text: string, afterWrite: (writeCount: number) => void = () => {}) {
  const written: string[] = []
  const state = { holding: false, mounted: true }
  const transport = {
    getPtyId: () => PTY_ID,
    isConnected: () => true,
    isHoldingInput: () => state.holding,
    sendInput: vi.fn(() => true),
    sendInputAccepted: vi.fn(async (data: string) => {
      written.push(data)
      afterWrite(written.length)
      return true
    })
  }
  const terminal = {
    modes: { bracketedPasteMode: true },
    options: { ignoreBracketedPasteMode: false },
    input: vi.fn(),
    paste: vi.fn()
  }
  const paste = () =>
    pasteTextIntoTerminalPane({
      pane: { id: 1, leafId: 'leaf-1', terminal },
      text,
      source: 'paste-event',
      ptyId: PTY_ID,
      runtime: { platform: 'darwin', runtimeKey: `remote:${PTY_ID}`, kind: 'remote-runtime' },
      transport,
      inputKind: 'driving',
      isTargetCurrent: () => true,
      canContinue: () => state.mounted
    })
  return { written, state, paste }
}

const chunkedText = `${'x'.repeat(TERMINAL_PASTE_DIRECT_MAX_BYTES + 1024)}\nlast line`

describe('pasteTextIntoTerminalPane chunked bracketed paste', () => {
  it.each([
    { name: 'the transport starts holding input', holding: true, mounted: true, closes: true },
    { name: 'the pane unmounts', holding: false, mounted: false, closes: false },
    {
      name: 'the pane unmounts while the transport holds input',
      holding: true,
      mounted: false,
      closes: false
    }
  ])(
    'after the first chunk, $name: sends the close only if the target is still there',
    async (c) => {
      const fixture = createPaneFixture(chunkedText, (writeCount) => {
        if (writeCount === 2) {
          fixture.state.holding = c.holding
          fixture.state.mounted = c.mounted
        }
      })

      const result = await fixture.paste()

      expect(result).toMatchObject({ status: 'cancelled', reason: 'target-disconnected' })
      expect(fixture.written[0]).toBe(BRACKETED_PASTE_START)
      expect(fixture.written).toHaveLength(c.closes ? 3 : 2)
      expect(fixture.written.at(-1) === BRACKETED_PASTE_END).toBe(c.closes)
    }
  )

  it('writes every chunk and one close when nothing interrupts it', async () => {
    const fixture = createPaneFixture(chunkedText)

    const result = await fixture.paste()

    expect(result.status).toBe('pasted')
    expect(fixture.written[0]).toBe(BRACKETED_PASTE_START)
    expect(fixture.written.filter((data) => data === BRACKETED_PASTE_END)).toHaveLength(1)
    expect(fixture.written.at(-1)).toBe(BRACKETED_PASTE_END)
    expect(fixture.written.length).toBeGreaterThan(3)
  })
})

const PASTE_MODE_ON = '\x1b[?2004h'
const PROMPT_MARK = '\x1b]133;A\x07'

type StartingPaneOptions = {
  fresh?: boolean
  connected?: boolean
  asked?: string
  bound?: boolean
  startedOnServer?: boolean
  acknowledges?: boolean
  fromLastMount?: PtyPreconnectInputEntry[]
  keepForNextMount?: (input: PtyPreconnectInputEntry) => boolean
}

function createStartingPane({
  fresh = true,
  connected = true,
  asked = PTY_ID,
  bound = true,
  startedOnServer = false,
  acknowledges = true,
  ...handoff
}: StartingPaneOptions = {}) {
  const sent: string[] = []
  const state = {
    connected,
    refusing: false,
    refusingChunks: false,
    silent: false,
    hasStartupWork: false,
    // As the remote transport: it holds input until its first connect is done.
    holding: !bound || !connected,
    ptyId: bound ? asked : null
  }
  const terminal = {
    modes: { bracketedPasteMode: false },
    buffer: { active: { cursorX: 0 } },
    options: { ignoreBracketedPasteMode: false },
    input: (data: string) => sent.push(data),
    paste: (data: string) => sent.push(data.replace(/\n/g, '\r'))
  }
  let callbacks: PtyCallbacks = {}
  const inner: PtyTransport = {
    connect: (options) => {
      callbacks = options.callbacks
    },
    attach: (options) => {
      callbacks = options.callbacks
    },
    disconnect: () => {},
    sendInput: (data) => !state.refusing && sent.push(data) > 0,
    sendInputAccepted: async (data, _inputKind, options) => {
      const accepted = !state.refusing && !state.refusingChunks && sent.push(data) > 0
      // As the remote input journal: with no ack, only a withdrawal settles the write.
      return state.silent
        ? new Promise((resolve) =>
            options?.signal?.addEventListener('abort', () => resolve(false), { once: true })
          )
        : accepted
    },
    ...(acknowledges ? {} : { sendInputAccepted: undefined }),
    sendInputImmediate: () => true,
    resize: () => true,
    isConnected: () => state.connected,
    isHoldingInput: () => state.holding,
    getPtyId: () => state.ptyId
  }
  const transport = withEarlyPasteQueue(inner, {
    terminal,
    isWindowsHost: () => false,
    dropsPaste: () => false,
    takeStartedOnServer: () => startedOnServer,
    whenOutputParsed: async () => {},
    onRefused: () => {},
    onReplaced: () => {},
    followsWake: () => false,
    releasePreconnectInput: () => !state.hasStartupWork,
    ...handoff
  })
  transport.attach({ existingPtyId: asked, callbacks: {} })
  if (fresh) {
    transport.earlyPaste?.shellStarted(PTY_ID, true)
  }
  return {
    sent,
    state,
    terminal,
    print: (data: string) => callbacks.onData?.(data),
    attached: async () => {
      callbacks.onConnect?.()
      await vi.advanceTimersByTimeAsync(1)
    },
    detach: () => transport.detach?.(),
    discard: () => transport.discardPreconnectInput?.(),
    abandon: () => transport.abandonPreconnectInput?.(),
    destroy: () => transport.destroy?.(),
    restart: async () => {
      await transport.connect({ url: '', callbacks: {} })
      transport.earlyPaste?.shellStarted(state.ptyId ?? PTY_ID, true)
    },
    type: (data: string) => transport.sendInput(data, 'driving'),
    typeAcknowledged: (data: string, signal?: AbortSignal) =>
      transport.sendInputAccepted?.(data, 'driving', { signal }),
    paste: (
      text: string,
      isTargetCurrent = (mayBeUnconnected = false) => mayBeUnconnected || state.connected
    ) =>
      pasteTextIntoTerminalPane({
        pane: { id: 1, leafId: 'leaf-1', terminal },
        text,
        source: 'paste-event',
        ptyId: state.ptyId ?? PTY_ID,
        runtime: { platform: 'darwin', runtimeKey: `remote:${PTY_ID}`, kind: 'remote-runtime' },
        transport,
        inputKind: 'driving',
        isTargetCurrent,
        canContinue: () => true
      })
  }
}

function stubWindowRelease(): (ptyId: string) => void {
  let onRelease = () => {}
  const ownership = { onRelease: (listener: () => void) => ((onRelease = listener), vi.fn()) }
  const pty = new Proxy({}, { get: () => () => () => {} })
  vi.stubGlobal('window', { api: { ownership, pty } })
  return (ptyId) => {
    beginOwnershipReleaseHold('transfer-1', [ptyId])
    onRelease()
  }
}

describe('a paste made before the shell is ready', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('waits while the first prompt is being printed, then goes out in order with paste markers', async () => {
    const pane = createStartingPane()
    await pane.attached()
    pane.type('a')
    pane.terminal.buffer.active.cursorX = 1
    await pane.paste('echo one\necho two\n')
    pane.type('b')
    pane.type('\r')
    pane.print(`${PROMPT_MARK}demo$ `)
    await vi.advanceTimersByTimeAsync(1000)
    expect(pane.sent).toEqual(['a'])

    pane.print(PASTE_MODE_ON)
    expect(pane.sent.join('')).toBe('a\x1b[200~echo one\recho two\r\x1b[201~b\r')
  })

  it.each([
    ['one chunk', [`${PROMPT_MARK}demo$ ${PASTE_MODE_ON}agent\r\n\x1b[?2004l`]],
    ['two chunks', [`${PROMPT_MARK}demo$ `, `${PASTE_MODE_ON}agent\r\n\x1b[?2004l`]]
  ])('waits for the agent that the first prompt starts at once, in %s', async (_name, chunks) => {
    const pane = createStartingPane()
    await pane.paste('fix this\nplease\n')
    chunks.forEach(pane.print)
    await vi.advanceTimersByTimeAsync(3000)
    expect(pane.sent).toEqual([])

    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual(['\x1b[200~fix this\rplease\r\x1b[201~'])
  })

  it('waits for a remote terminal that has not said what its shell supports', async () => {
    const pane = createStartingPane({ fresh: false, connected: false })
    await expect(pane.paste('echo demo\n')).resolves.toMatchObject({ status: 'pasted' })
    expect(pane.sent).toEqual([])

    Object.assign(pane.state, { connected: true, holding: false })
    pane.terminal.modes.bracketedPasteMode = true
    await pane.attached()
    expect(pane.sent).toEqual(['\x1b[200~echo demo\r\x1b[201~'])
  })

  it('still waits after attaching to a remote shell that is starting', async () => {
    const pane = createStartingPane({ fresh: false, connected: false, startedOnServer: true })
    await pane.paste('echo demo\n')
    Object.assign(pane.state, { connected: true, holding: false })
    await pane.attached()
    await vi.advanceTimersByTimeAsync(3000)
    expect(pane.sent).toEqual([])

    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual(['\x1b[200~echo demo\r\x1b[201~'])
  })

  it('goes out once attached to an old remote terminal whose program says nothing', async () => {
    const pane = createStartingPane({ fresh: false, connected: false })
    await pane.paste('echo demo\n')
    pane.type('x')
    Object.assign(pane.state, { connected: true, holding: false })
    await pane.attached()
    expect(pane.sent).toEqual(['echo demo\r', 'x'])
  })

  it.each([true, false])(
    'is refused, not swallowed, at a pane with no connection (attached before: %s)',
    async (wasAttached) => {
      const pane = createStartingPane({ fresh: false })
      if (wasAttached) {
        await pane.attached()
      }
      Object.assign(pane.state, { connected: false, refusing: true })
      await expect(pane.paste('echo demo\n')).resolves.toMatchObject({ status: 'cancelled' })
      expect(pane.type('x')).toBe(false)
    }
  )

  it('never sends an acknowledged write that its caller gave up while it was held', async () => {
    const pane = createStartingPane()
    await pane.paste('echo demo\n')
    const caller = new AbortController()
    const givenUp = pane.typeAcknowledged('/tmp/a ', caller.signal)
    const kept = pane.typeAcknowledged('/tmp/b ')
    caller.abort()
    await expect(givenUp).resolves.toBe(false)
    pane.print(PASTE_MODE_ON)
    await expect(kept).resolves.toBe(true)
    expect(pane.sent).toEqual(['\x1b[200~echo demo\r\x1b[201~', '/tmp/b '])
  })

  it('moves to another window whole when an SSH pane is still sending it', async () => {
    const release = stubWindowRelease()
    const pane = createStartingPane({ asked: 'ssh-pty-1', acknowledges: false })
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.type('x')
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual([BRACKETED_PASTE_START])
    await vi.advanceTimersByTimeAsync(2)
    const before = pane.sent.join('')
    release('ssh-pty-1')
    const moved = takeOwnershipHeldInput('transfer-1')['ssh-pty-1'].map(({ data }) => data)
    abortOwnershipReleaseHold('transfer-1', () => {})
    await vi.advanceTimersByTimeAsync(100)
    expect(pane.sent.join('')).toBe(before)
    expect(before + moved.join('')).toBe(`\x1b[200~${'a'.repeat(100_000)}\r\x1b[201~x`)
  })

  it('keeps an agent prompt out of a large paste that is being sent', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.print(PASTE_MODE_ON)
    const prompt = runTerminalPtyInputTransaction(PTY_ID, async () => pane.sent.push('prompt\r'))
    await vi.advanceTimersByTimeAsync(100)
    await prompt
    expect(pane.sent.join('')).toBe(`\x1b[200~${'a'.repeat(100_000)}\r\x1b[201~prompt\r`)
  })

  it.each([
    [
      'goes out after the Enter of an agent prompt',
      'x',
      ['prompt', '\r', '\x1b[200~echo demo\r\x1b[201~', 'x']
    ],
    ['is dropped by Ctrl+C during an agent prompt', '\x03', ['prompt', '\x03', '\r']]
  ])('%s', async (_name, key, expected) => {
    const pane = createStartingPane()
    await pane.paste('echo demo\n')
    let pressEnter = () => {}
    const prompt = runTerminalPtyInputTransaction(PTY_ID, async () => {
      pane.sent.push('prompt')
      await new Promise<void>((resolve) => (pressEnter = resolve))
      pane.sent.push('\r')
    })
    pane.print(PASTE_MODE_ON)
    pane.type(key)
    pressEnter()
    await prompt
    await vi.advanceTimersByTimeAsync(1)
    expect(pane.sent).toEqual(expected)
  })

  it('is dropped by Ctrl+C, which goes out at once', async () => {
    const pane = createStartingPane()
    await pane.paste('echo demo\n')
    pane.type('x')
    pane.type('\x03')
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual(['\x03'])
  })

  it('is cut and closed by Ctrl+C while it is being sent, and a second key follows it', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.print(PASTE_MODE_ON)
    pane.type('\x03')
    pane.type('\x1a')
    pane.type('y')
    await vi.advanceTimersByTimeAsync(1)
    expect(pane.sent.slice(1)).toEqual([BRACKETED_PASTE_END, '\x03', '\x1a', 'y'])
  })

  it('lets Ctrl+C out at once when the host never confirms a chunk', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.print(PASTE_MODE_ON)
    pane.state.silent = true
    await vi.advanceTimersByTimeAsync(1)
    pane.type('\x03')
    await vi.advanceTimersByTimeAsync(1)
    expect(pane.sent.map((data) => data.slice(0, 6))).toEqual([
      BRACKETED_PASTE_START,
      'aaaaaa',
      BRACKETED_PASTE_END,
      '\x03'
    ])
  })

  it('does not hold keys for good when the host never confirms a chunk', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.print(PASTE_MODE_ON)
    pane.state.silent = true
    await vi.advanceTimersByTimeAsync(TERMINAL_REMOTE_PASTE_OPERATION_TIMEOUT_MS + 1)
    pane.type('y')
    expect(pane.sent.slice(2)).toEqual([BRACKETED_PASTE_END, 'y'])
  })

  it('goes out in order as is when the shell stays silent, and a second paste does not wait', async () => {
    const pane = createStartingPane()
    await pane.paste('echo demo\n')
    pane.type('x')
    await vi.advanceTimersByTimeAsync(9_900)
    expect(pane.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    await pane.paste('echo again\n')
    expect(pane.sent).toEqual(['echo demo\r', 'x', 'echo again\r'])
  })

  it('goes out before the pane lets go of its terminal', async () => {
    const pane = createStartingPane()
    await pane.paste('echo demo\n')
    pane.type('x')
    pane.detach()
    expect(pane.sent).toEqual(['echo demo\r', 'x'])
  })

  it.each(['moves', 'fails to move'])(
    'goes out once, in order, when its tab %s',
    async (outcome) => {
      const release = stubWindowRelease()
      const pane = createStartingPane({ asked: 'pty-1' })
      await pane.paste('echo demo\n')
      pane.type('x')
      release('pty-1')
      const written: string[] = []
      if (outcome === 'moves') {
        written.push(...takeOwnershipHeldInput('transfer-1')['pty-1'].map(({ data }) => data))
      }
      abortOwnershipReleaseHold('transfer-1', (_ptyId, { data }) => void written.push(data))
      pane.print(PASTE_MODE_ON)
      pane.detach()
      expect([written, pane.sent]).toEqual([['echo demo\rx'], []])
    }
  )

  it('never moves into another terminal that the pane got meanwhile', async () => {
    const release = stubWindowRelease()
    const pane = createStartingPane({ asked: 'pty-1' })
    await pane.paste('echo demo\n')
    pane.state.ptyId = 'pty-2'
    await pane.restart()
    release('pty-2')
    const written: string[] = []
    abortOwnershipReleaseHold('transfer-1', (_ptyId, { data }) => void written.push(data))
    expect([written, pane.sent]).toEqual([[], []])
  })

  it('is not held once its window is giving the terminal away', async () => {
    const release = stubWindowRelease()
    const pane = createStartingPane({ asked: 'pty-1' })
    release('pty-1')
    await pane.paste('echo demo\n')
    pane.type('x')
    abortOwnershipReleaseHold('transfer-1', () => {})
    expect(pane.sent).toEqual(['echo demo\r', 'x'])
  })

  it('keeps what a refused write left, in order, for the next attach', async () => {
    const pane = createStartingPane()
    await pane.paste('echo demo\n')
    pane.type('x')
    pane.state.refusing = true
    pane.print(PASTE_MODE_ON)
    pane.type('y')
    expect(pane.sent).toEqual([])
    pane.state.refusing = false
    await pane.attached()
    expect(pane.sent).toEqual(['\x1b[200~echo demo\r\x1b[201~', 'x', 'y'])
  })

  it('is not held for a pane that is gone', async () => {
    const pane = createStartingPane()
    await expect(pane.paste('echo demo\n', () => false)).resolves.toMatchObject({
      status: 'cancelled'
    })
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual([])
  })

  it.each(['x', '\x03'])(
    'ends at a refused chunk, which is not sent again, with %j typed meanwhile',
    async (key) => {
      const pane = createStartingPane()
      await pane.paste(`${'a'.repeat(100_000)}\n`)
      pane.state.refusing = true
      pane.print(PASTE_MODE_ON)
      pane.type(key)
      await vi.advanceTimersByTimeAsync(1)
      pane.state.refusing = false
      pane.type('y')
      // Enter after half a paste would run it, so an ordinary key goes with the rest.
      expect(pane.sent.join('')).toBe(key === 'x' ? 'y' : `${BRACKETED_PASTE_END}${key}y`)
    }
  )

  it('is closed at once when a chunk after its start marker is refused', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.print(PASTE_MODE_ON)
    pane.state.refusingChunks = true
    await vi.advanceTimersByTimeAsync(1)
    expect(pane.sent).toEqual([BRACKETED_PASTE_START, BRACKETED_PASTE_END])
  })

  it('closes a large paste once when Ctrl+C cuts it and a second one behind it', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(70_000)}\n`)
    await pane.paste(`${'b'.repeat(70_000)}\n`)
    pane.print(PASTE_MODE_ON)
    for (let turn = 0; turn < 50 && !pane.sent.at(-1)?.includes('\r'); turn += 1) {
      await vi.advanceTimersByTimeAsync(1)
    }
    pane.type('\x03')
    await vi.advanceTimersByTimeAsync(1)
    expect(pane.sent.join('')).toBe(`\x1b[200~${'a'.repeat(70_000)}\r\x1b[201~\x03`)
  })

  it('has paste markers when the shell gets ready while a large paste is being measured', async () => {
    const pane = createStartingPane()
    const pasted = pane.paste('a\n'.repeat(150_000))
    pane.terminal.modes.bracketedPasteMode = true
    pane.print(PASTE_MODE_ON)
    await vi.advanceTimersByTimeAsync(100)
    await pasted
    expect(pane.sent[0]).toBe(BRACKETED_PASTE_START)
    expect(pane.sent.at(-1)).toBe(BRACKETED_PASTE_END)
  })

  it('stops when the pane gets another terminal while a chunk is on its way', async () => {
    const pane = createStartingPane()
    await pane.paste(`${'a'.repeat(100_000)}\n`)
    pane.print(PASTE_MODE_ON)
    pane.state.ptyId = 'remote:env-1:pty-2'
    await vi.advanceTimersByTimeAsync(100)
    expect(pane.sent).toHaveLength(1)
  })

  it('sends a paste over 1 MiB whole and in chunks, before the keys typed after it', async () => {
    const pane = createStartingPane()
    const pasted = pane.paste(`${'a'.repeat(1_100_000)}\n`)
    await vi.advanceTimersByTimeAsync(100)
    await pasted
    pane.type('x')
    pane.print(PASTE_MODE_ON)
    pane.type('y')
    await vi.advanceTimersByTimeAsync(200)
    expect(Math.max(...pane.sent.map((data) => data.length))).toBe(16_384)
    expect(pane.sent.join('')).toBe(`\x1b[200~${'a'.repeat(1_100_000)}\r\x1b[201~xy`)
  })

  it('waits again after a restart that never reported the old shell as gone', async () => {
    const pane = createStartingPane()
    pane.print(PASTE_MODE_ON)
    await pane.restart()
    await pane.paste('echo demo\n')
    expect(pane.sent).toEqual([])
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual(['\x1b[200~echo demo\r\x1b[201~'])
  })

  it.each([
    ['another terminal', PTY_ID, 'remote:env-1:pty-2'],
    ['a fresh shell that reuses the id', 'pty-1', 'pty-1']
  ])('made before the bind never runs in %s', async (_name, asked, started) => {
    const pane = createStartingPane({ fresh: false, connected: false, asked, bound: false })
    await pane.paste('cd build\nrm -rf *\n')
    pane.type('x')
    pane.state.holding = false
    await pane.restart()
    Object.assign(pane.state, { connected: true, ptyId: started })
    await pane.attached()
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual([])
  })

  it('does not run later once Orca said it was not sent', async () => {
    const pane = createStartingPane({ fresh: false, bound: false })
    await pane.paste('echo demo\n')
    pane.discard()
    Object.assign(pane.state, { ptyId: PTY_ID, holding: false })
    await pane.attached()
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual([])
  })

  it.each(['startup work appeared', 'its connection was given up'])(
    'made before the bind never runs once %s',
    async (reason) => {
      const pane = createStartingPane({ fresh: false, connected: false, bound: false })
      await pane.paste('rm x\nmake\n')
      if (reason === 'startup work appeared') {
        pane.state.hasStartupWork = true
      } else {
        pane.abandon()
      }
      Object.assign(pane.state, { connected: true, ptyId: PTY_ID, holding: false })
      await pane.attached()
      pane.detach()
      expect(pane.sent).toEqual([])
    }
  )

  it('stays one paste, sent once, when its split remounts twice before the bind', async () => {
    const key = makePaneKey('tab-1', '11111111-1111-4111-8111-111111111111')
    let handle = beginDeferredSplitPaneHandoff(key, Promise.resolve('/'))
    const mount = (fromLastMount: PtyPreconnectInputEntry[] = []) =>
      createStartingPane({
        fresh: false,
        connected: false,
        bound: false,
        startedOnServer: true,
        fromLastMount,
        keepForNextMount: deferredSplitPaneConnectionInput(handle).onPreconnectInput
      })
    const remount = (old: ReturnType<typeof mount>) => {
      old.destroy()
      releaseDeferredSplitPaneHandoff(handle)
      const claimed = claimDeferredSplitPaneHandoff(key)
      handle = claimed?.handle ?? handle
      return mount(splitAtWaitingPaste(claimed?.preconnectInput ?? [])[1])
    }
    const first = mount()
    await first.paste('echo demo\n')
    first.type('x')
    const pane = remount(remount(first))
    discardDeferredSplitPaneHandoffForKey(key)

    Object.assign(pane.state, { connected: true, ptyId: PTY_ID, holding: false })
    await pane.attached()
    pane.print(PASTE_MODE_ON)
    expect(pane.sent).toEqual(['\x1b[200~echo demo\r\x1b[201~', 'x'])
  })

  it('does not swallow keys at a pane that lost its terminal, or replay them later', async () => {
    const pane = createStartingPane()
    await pane.attached()
    await pane.paste('echo demo\n')
    Object.assign(pane.state, { connected: false, ptyId: null, refusing: true })
    await vi.advanceTimersByTimeAsync(10_100)
    expect(pane.type('x')).toBe(false)

    Object.assign(pane.state, { connected: true, ptyId: PTY_ID, refusing: false })
    await pane.attached()
    expect(pane.sent).toEqual([])
  })
})
