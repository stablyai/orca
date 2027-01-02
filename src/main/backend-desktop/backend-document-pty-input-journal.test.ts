import type { InputAck, NumberedInput } from '#shared/terminal/input/numbered-input'
import type { Session } from '../daemon/sessions/session'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createMockPortPair } from './backend-document-port-test-harness'

type Answer = { id: string; backendRun: string; inputShell?: string }
type WriteFrame = { c: string; p: NumberedInput & { id: string; data: string } }

async function setupJournalHarness(opts?: {
  incarnations?: string[]
  storage?: Map<string, string>
  onSpawn?: (args: { sessionId?: string } | undefined) => Promise<Answer>
}) {
  vi.resetModules()
  vi.useFakeTimers()
  const incarnations = opts?.incarnations ?? ['one', 'two', 'three']
  const ports = incarnations.map(() => createMockPortPair())
  let portIndex = 0
  const ipc = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    invoke: async (_channel: string, args?: { sessionId?: string }): Promise<unknown> =>
      opts?.onSpawn
        ? opts.onSpawn(args)
        : { id: args?.sessionId ?? 't', backendRun: incarnations[portIndex], inputShell: 'shell-1' }
  })
  vi.stubGlobal('addEventListener', ipc.on.bind(ipc))
  if (opts?.storage) {
    const store = opts.storage
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key)
    })
  }
  vi.doMock('electron', () => ({ ipcRenderer: ipc }))
  vi.doMock(import('#shared/backend/desktop-core-owner-switch'), async (importOriginal) => ({
    ...(await importOriginal()),
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  vi.doMock(import('../../preload/backend/acquire-backend-port'), async (importOriginal) => ({
    ...(await importOriginal()),
    acquireBackendPort: async () => ({
      port: ports[portIndex].rendererSide,
      incarnation: incarnations[portIndex]
    })
  }))
  const { ptyApi } = await import('../../preload/api/terminal/pty-bridge')
  const { writeNumberedSessionInput } = await import('../daemon/sessions/session-input-path')

  let shellText = ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the Session fields read by writeNumberedSessionInput.
  const session = {
    incarnationId: 'shell-1',
    isAlive: true,
    write: (data: string) => void (shellText += data)
  } as unknown as Session

  const framesByPort = ports.map((pair, index) => {
    const frames: WriteFrame[] = []
    pair.backendSide.toBackendPort().onMessage((frame) => {
      if (
        frame &&
        typeof frame === 'object' &&
        'method' in frame &&
        (frame.method === 'pty:writeAccepted' || frame.method === 'pty:kill') &&
        'id' in frame &&
        typeof frame.id === 'string'
      ) {
        pair.backendSide.postMessage({
          id: frame.id,
          ok: true,
          result: true,
          _meta: { runtimeId: incarnations[index] }
        })
        return
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects only pty:write frames emitted on the port.
      const typed = frame as WriteFrame
      if (typed.c === 'pty:write') {
        frames.push(typed)
      }
    })
    return frames
  })

  const lost: string[] = []
  ptyApi.onDroppedReconnectInput?.((ids) => lost.push(...ids))
  ptyApi.onData(() => {})
  await vi.advanceTimersByTimeAsync(0)

  const settle = (index: number, ack: InputAck, id = 't'): void => {
    ports[index].backendSide.postMessage({
      t: 'pty',
      c: 'pty:inputSettled',
      p: { id, ...ack }
    })
  }

  const apply = (frame: WriteFrame, onReply?: (ack: InputAck) => void): void => {
    writeNumberedSessionInput(session, frame.p.data, frame.p, onReply ?? (() => {}))
  }

  const attach = (id = 't') => ptyApi.spawn({ cols: 80, rows: 24, sessionId: id })

  const disconnect = async (unavailable = false): Promise<void> => {
    ipc.emit(
      'backend:connectionChanged',
      {},
      unavailable ? { connected: false, unavailable: true } : { connected: false }
    )
    await vi.advanceTimersByTimeAsync(0)
  }

  const reopen = async (nextIndex: number): Promise<void> => {
    portIndex = nextIndex
    ipc.emit('backend:connectionChanged', {}, { connected: true })
    await vi.advanceTimersByTimeAsync(0)
  }

  const cleanup = (): void => {
    for (const pair of ports) {
      pair.backendSide.close()
    }
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }

  return {
    ipc,
    ports,
    ptyApi,
    framesByPort,
    lost,
    getShellText: () => shellText,
    settle,
    apply,
    attach,
    disconnect,
    reopen,
    cleanup
  }
}

it('(a) delivers each byte once across two lost connections and waits for attach on restart', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'b', 'driving')
    h.ptyApi.write('t', 'c', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    // Shell receives "b", but its confirmation and "c" are lost with the first connection.
    h.apply(h.framesByPort[0][0])

    await h.disconnect()
    h.ptyApi.write('t', '\r', 'driving')
    await h.reopen(1)
    // A restarted backend must not receive waiting input before the pane attaches.
    expect(h.framesByPort[1]).toEqual([])
    expect(
      await h.ptyApi.writeAccepted('t', 'v', 'driving', { requireWriteSettlement: true })
    ).toBe(false)

    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
    h.framesByPort[1].slice(0, 2).forEach((frame) => h.apply(frame))

    await h.disconnect()
    h.ptyApi.write('t', 'd', 'driving')
    const ctrlC = h.ptyApi.writeAccepted('t', '\x03', 'driving')
    await h.reopen(2)
    expect(h.framesByPort[2]).toEqual([])

    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[2].map(({ p }) => [p.data, p.resumed])).toEqual([
      ['b', true],
      ['c', true],
      ['\r', true],
      ['d', undefined],
      ['\x03', true]
    ])
    h.framesByPort[2].forEach((frame) => h.apply(frame, (ack) => h.settle(2, ack)))
    // Ctrl+C confirms immediately via resumed without waiting 2 s.
    await vi.advanceTimersByTimeAsync(0)
    await expect(ctrlC).resolves.toBe(true)
    expect(h.getShellText()).toBe('bc\rd\x03')
  } finally {
    h.cleanup()
  }
})

it('(b) refuses a command and Enter after a drop even across a second disconnected event', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    await h.disconnect()
    await vi.advanceTimersByTimeAsync(35_000)
    // Second disconnected event (backend unavailable) must not clear the interrupted mark.
    await h.disconnect(true)
    h.ptyApi.write('t', 'rm -rf', 'driving')
    h.ptyApi.write('t', '\r', 'driving')
    await h.reopen(1)
    await h.attach()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.lost).toEqual(['t'])
    expect(h.framesByPort[1]).toEqual([])
  } finally {
    h.cleanup()
  }
})

it('(c) refuses Enter before and right after attach following a drop', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    await h.disconnect()
    await vi.advanceTimersByTimeAsync(35_000)

    await h.reopen(1)
    // Before attach: Enter is refused and stays marked.
    h.ptyApi.write('t', '\r', 'driving')
    await h.attach()
    // Right after attach: Enter is refused and extends the 700 ms pause rather than ending it.
    await vi.advanceTimersByTimeAsync(100)
    h.ptyApi.write('t', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(500)
    h.ptyApi.write('t', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1]).toEqual([])
  } finally {
    h.cleanup()
  }
})

it('(d) drops a second key whose own age passes the limit even after the first was confirmed', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    h.ptyApi.write('t', 'b', 'driving')
    await vi.advanceTimersByTimeAsync(29_000)
    const { stream } = h.framesByPort[0][0].p
    h.settle(0, { stream, shell: 'shell-1', applied: 1 })
    await vi.advanceTimersByTimeAsync(0)
    await h.disconnect()
    await vi.advanceTimersByTimeAsync(2_000)
    await h.reopen(1)
    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.lost).toEqual(['t'])
    expect(h.framesByPort[1]).toEqual([])
  } finally {
    h.cleanup()
  }
})

it('(e) drops immediately and sends nothing when closed input exceeds 1 MiB', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    await h.disconnect()
    const oversized = 'a'.repeat(1024 * 1024 + 64)
    await expect(h.ptyApi.writeAccepted('t', oversized, 'driving')).resolves.toBe(false)
    expect(h.lost).toEqual(['t'])
    await h.reopen(1)
    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1]).toEqual([])
  } finally {
    h.cleanup()
  }
})

it('delivers a key typed 700 ms or more after attach following a drop', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    await h.disconnect()
    await vi.advanceTimersByTimeAsync(35_000)
    await h.reopen(1)
    // Keys before attach remain refused.
    h.ptyApi.write('t', 'early', 'driving')
    await h.attach()
    await vi.advanceTimersByTimeAsync(700)
    h.ptyApi.write('t', 'ok', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1].map(({ p }) => p.data)).toEqual(['ok'])
  } finally {
    h.cleanup()
  }
})

it('(1) attached not-ready expiry recovers after 700 ms and never sends before attach on restart', async () => {
  let resolveStale!: (reply: Answer) => void
  let holdNext = false
  let backendRun = 'one'
  const h = await setupJournalHarness({
    incarnations: ['one', 'two', 'two'],
    onSpawn: (args) => {
      const id = args?.sessionId ?? 't'
      if (holdNext) {
        holdNext = false
        return new Promise((resolve) => {
          resolveStale = resolve
        })
      }
      return Promise.resolve({ id, backendRun, inputShell: 'shell-1' })
    }
  })
  try {
    // Part A: temporary not-ready past 30 s while attached uses 700 ms pause, not Infinity.
    await h.attach('t')
    h.ptyApi.write('t', 'a', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    const { stream } = h.framesByPort[0][0].p
    h.settle(0, { stream, shell: 'shell-1', applied: 0, reason: 'not-ready' }, 't')
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(Date.now() + 30_000)
    await vi.advanceTimersByTimeAsync(100)
    expect(h.lost).toEqual(['t'])
    await vi.advanceTimersByTimeAsync(700)
    h.ptyApi.write('t', 'recovered', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[0].at(-1)?.p.data).toBe('recovered')

    // Part B: after restart, retry timer, first key, stale old-backend reply, and same-backend reopen all wait for attach.
    await h.attach('u')
    holdNext = true
    const staleAttach = h.attach('t')
    const stream2 = h.framesByPort[0].at(-1)!.p.stream
    h.settle(0, { stream: stream2, shell: 'shell-1', applied: 0, reason: 'not-ready' }, 't')
    await vi.advanceTimersByTimeAsync(0)
    await h.disconnect()
    await h.reopen(1)
    // Retry timer fires before attach: must not send.
    await vi.advanceTimersByTimeAsync(200)
    // First key on an empty restarted terminal before attach: must not send.
    h.ptyApi.write('u', 'first', 'driving')
    // Stale attach reply from the old backend arriving after reopen: must not count.
    resolveStale({ id: 't', backendRun: 'one', inputShell: 'shell-1' })
    await staleAttach
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1]).toEqual([])
    // Same-backend reopen after restart but before first attach: must not count as attached.
    await h.disconnect()
    await h.reopen(2)
    await vi.advanceTimersByTimeAsync(200)
    expect(h.framesByPort[2]).toEqual([])

    backendRun = 'two'
    await h.attach('t')
    await h.attach('u')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[2].map(({ p }) => [p.id, p.data])).toEqual([
      ['t', 'recovered'],
      ['u', 'first']
    ])
  } finally {
    h.cleanup()
  }
})

it('(2, 3, 5) keeps Infinity across unbound input and refuses Escape and verified sends during the 700 ms pause', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    await h.disconnect()
    await vi.advanceTimersByTimeAsync(35_000)

    // Unbound Enter on the same id or transferred via bindInterruptedLine must not lower Infinity.
    h.ptyApi.refuseUnboundInput?.('t', '\r')
    h.ptyApi.refuseUnboundInput?.('pane-key', '\r')
    h.ptyApi.bindInterruptedLine?.('pane-key', 't')
    await h.reopen(1)
    expect(
      await h.ptyApi.writeAccepted('t', '\r', 'driving', { requireWriteSettlement: true })
    ).toBe(false)

    await h.attach()
    await vi.advanceTimersByTimeAsync(100)
    // Still paused for 700 ms: Enter, Escape, and verified sends are all refused.
    h.ptyApi.write('t', '\r', 'driving')
    await expect(h.ptyApi.writeAccepted('t', '\x1b', 'driving')).resolves.toBe(false)
    await expect(
      h.ptyApi.writeAccepted('t', '\r', 'driving', { requireWriteSettlement: true })
    ).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1]).toEqual([])

    // Ctrl+C passes during the 700 ms pause and clears it.
    const ctrlC = h.ptyApi.writeAccepted('t', '\x03', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1].map(({ p }) => p.data)).toEqual(['\x03'])
    h.settle(1, { stream: h.framesByPort[1][0].p.stream, shell: 'shell-1', applied: 1 })
    await expect(ctrlC).resolves.toBe(true)
    await expect(
      h.ptyApi.writeAccepted('t', '\r', 'driving', { requireWriteSettlement: true })
    ).resolves.toBe(true)
  } finally {
    h.cleanup()
  }
})

it('(4) saves a terminal whose 700 ms pause is still running across a reload', async () => {
  const storage = new Map<string, string>()
  const first = await setupJournalHarness({ storage })
  try {
    await first.attach()
    first.ptyApi.write('t', 'a', 'driving')
    await first.disconnect()
    await vi.advanceTimersByTimeAsync(35_000)
    await first.reopen(1)
    await first.attach()
    await vi.advanceTimersByTimeAsync(100)
    first.ipc.emit('pagehide')
  } finally {
    first.cleanup()
  }

  const next = await setupJournalHarness({ storage })
  try {
    await next.attach()
    await vi.advanceTimersByTimeAsync(100)
    next.ptyApi.write('t', '\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(next.lost).toEqual(['t'])
    expect(next.framesByPort[0]).toEqual([])
  } finally {
    next.cleanup()
  }
})

it('(6) drops only waiting text with notice on phone takeover and never sends it after hand-back', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    const takeOver = () =>
      h.ipc.emit('runtime:terminalDriverChanged', {}, { ptyId: 't', driver: { kind: 'mobile' } })
    h.ptyApi.write('t', 'rm -rf\r', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    // Sent text that only misses its confirmation gives no notice and no pause.
    takeOver()
    expect(h.lost).toEqual([])
    await expect(
      h.ptyApi.writeAccepted('t', 'v', 'driving', { requireWriteSettlement: true })
    ).resolves.toBe(true)
    const { stream } = h.framesByPort[0][0].p
    h.settle(0, { stream, shell: 'shell-1', applied: 0, reason: 'not-ready' })
    await vi.advanceTimersByTimeAsync(0)

    takeOver()
    expect(h.lost).toEqual(['t'])
    h.ipc.emit('runtime:terminalDriverChanged', {}, { ptyId: 't', driver: { kind: 'desktop' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.framesByPort[0]).toHaveLength(1)
  } finally {
    h.cleanup()
  }
})

it('(7) settles earlier waiting callers on cumulative confirmation while paired journals keep exact matching', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    const second = h.ptyApi.writeAccepted('t', '\x03', 'driving')
    h.ptyApi.write('t', 'c', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    const { stream } = h.framesByPort[0][0].p
    h.settle(0, { stream, shell: 'shell-1', applied: 3 })
    await expect(second).resolves.toBe(true)

    const { createRemoteRuntimeInputJournal } =
      await import('#shared/terminal/input/terminal-input-journal')
    const paired = createRemoteRuntimeInputJournal({ currentStream: () => null })
    const endpoint = { handle: 'p', incarnationId: null }
    paired.send(null, endpoint, [
      { text: 'a', queryReply: false },
      { text: 'b', queryReply: false },
      { text: 'c', queryReply: false }
    ])
    const pairedSecond = paired.whenAcknowledged(2)
    paired.acknowledge(3, 'applied')
    await expect(pairedSecond).resolves.toBe(false)
    paired.discard()
  } finally {
    h.cleanup()
  }
})

it('(8) keeps a key typed after a second quick loss and before the attach', async () => {
  const h = await setupJournalHarness({ incarnations: ['one', 'two', 'two'] })
  try {
    await h.attach()
    await h.disconnect()
    await h.reopen(1)
    await h.disconnect()
    await h.reopen(2)
    h.ptyApi.write('t', 'k', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[2]).toEqual([])
    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[2].map(({ p }) => [p.data, p.seq])).toEqual([['k', 1]])
  } finally {
    h.cleanup()
  }
})

it('(8) forgets terminals that moved, were stopped, or ended unseen during a restart', async () => {
  const h = await setupJournalHarness()
  const kept = (id: string) => h.ptyApi.keepsInput?.(id)
  try {
    for (const id of ['moved', 'ended', 'live', 'stopped']) {
      await h.attach(id)
    }
    h.ports[0].backendSide.postMessage({ t: 'pty', c: 'pty:detached', p: { id: 'moved' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(kept('moved')).toBe(false)
    await h.disconnect()
    await h.reopen(1)
    await h.attach('live')
    await h.attach('stopped')
    await vi.advanceTimersByTimeAsync(30_000)
    await h.disconnect()
    await h.reopen(2)
    expect(['ended', 'live', 'stopped'].map(kept)).toEqual([false, true, true])
    // No exit comes for a terminal that ended unseen, so the answer to its stop is the news.
    await h.ptyApi.kill('stopped')
    expect(['live', 'stopped'].map(kept)).toEqual([true, false])
  } finally {
    h.cleanup()
  }
})

// The last port leads back to the same backend, or to another one that answers after it opens.
it.each(['two', 'three'])(
  '(9) sends once after an attach asked while the port was closed, next port %s',
  async (next) => {
    let backendRun = 'one'
    let answer = Promise.resolve()
    const h = await setupJournalHarness({
      incarnations: ['one', 'two', next],
      onSpawn: () => answer.then(() => ({ id: 't', backendRun, inputShell: 'shell-1' }))
    })
    try {
      await h.attach()
      await h.disconnect()
      await h.reopen(1)
      backendRun = next
      h.ptyApi.write('t', 'k', 'driving')
      await h.disconnect()
      let send!: () => void
      answer = new Promise((resolve) => (send = resolve))
      const attached = h.attach()
      if (next === 'two') {
        send()
        await attached
      }
      await h.reopen(2)
      send()
      await attached
      h.ptyApi.write('t', 'n', 'driving')
      await vi.advanceTimersByTimeAsync(10)
      expect(h.framesByPort[2].map(({ p }) => p.data)).toEqual(['k', 'n'])
    } finally {
      h.cleanup()
    }
  }
)

it.each(['before', 'after'])(
  '(10) ends a reloaded pause 700 ms after an attach answered %s the port opens, without numbered input',
  async (answered) => {
    const storage = new Map([['orca.terminalInputWaitingAtReload', '["t"]']])
    const h = await setupJournalHarness({
      incarnations: ['one', 'one'],
      storage,
      onSpawn: async () => ({ id: 't', backendRun: 'one' })
    })
    try {
      await h.disconnect()
      if (answered === 'before') {
        await h.attach()
      }
      await h.reopen(1)
      if (answered === 'after') {
        await h.attach()
      }
      h.ptyApi.write('t', 'early', 'driving')
      await vi.advanceTimersByTimeAsync(700)
      h.ptyApi.write('t', 'ok', 'driving')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.framesByPort[1].map(({ p }) => p.data)).toEqual(['ok'])
    } finally {
      h.cleanup()
    }
  }
)

it('(11) keeps waiting text of a newer start when the stop of the older one is answered late', async () => {
  const h = await setupJournalHarness()
  try {
    await h.attach()
    const stopped = h.ptyApi.kill('t')
    await h.attach()
    h.ptyApi.write('t', 'echo ', 'driving')
    await stopped
    await h.disconnect()
    h.ptyApi.write('t', 'ok\r', 'driving')
    await h.reopen(1)
    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1].map(({ p }) => [p.data, p.seq])).toEqual([
      ['echo ', 1],
      ['ok\r', 2]
    ])
  } finally {
    h.cleanup()
  }
})

it('(12) sends nothing for an answer of another backend, which never replaces the current one', async () => {
  let backendRun = 'one'
  const h = await setupJournalHarness({
    onSpawn: async () => ({ id: 't', backendRun, inputShell: 'shell-1' })
  })
  const attachTo = async (run: string) => {
    backendRun = run
    await h.attach()
    await vi.advanceTimersByTimeAsync(0)
  }
  try {
    await attachTo('one')
    await h.disconnect()
    h.ptyApi.write('t', 'k', 'driving')
    await attachTo('one')
    await h.reopen(1)
    expect(h.framesByPort[1]).toEqual([])
    await attachTo('two')
    await attachTo('one')
    h.ptyApi.write('t', 'n', 'driving')
    await vi.advanceTimersByTimeAsync(10)
    expect(h.framesByPort[1].map(({ p }) => p.data)).toEqual(['k', 'n'])
  } finally {
    h.cleanup()
  }
})

it('(13) keeps what is typed in a second outage when the first one delivered older text', async () => {
  const h = await setupJournalHarness()
  // The shell has the text at once, but the connection is lost before a batched confirmation is due.
  const deliver = async (index: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0)
    let open = true
    const answer = (ack: InputAck): void => void (open && h.settle(index, ack))
    h.framesByPort[index].forEach((frame) => h.apply(frame, answer))
    await vi.advanceTimersByTimeAsync(1_000)
    open = false
  }
  try {
    await h.attach()
    h.ptyApi.write('t', 'a', 'driving')
    await deliver(0)
    await h.disconnect()
    h.ptyApi.write('t', 'b', 'driving')
    h.ptyApi.write('t', 'c', 'driving')
    await vi.advanceTimersByTimeAsync(16_000)
    await h.reopen(1)
    await h.attach()
    await deliver(1)
    await h.disconnect()
    h.ptyApi.write('t', 'd', 'driving')
    await vi.advanceTimersByTimeAsync(16_000)
    await h.reopen(2)
    await h.attach()
    await deliver(2)
    expect([h.getShellText(), h.lost]).toEqual(['abcd', []])
  } finally {
    h.cleanup()
  }
})

it('(14) keeps waiting text and its order when an attach cannot name the shell', async () => {
  let inputShell: string | undefined = 'shell-1'
  let backendRun = 'one'
  const h = await setupJournalHarness({
    onSpawn: async () => ({ id: 't', backendRun, inputShell })
  })
  try {
    await h.attach()
    await h.disconnect()
    h.ptyApi.write('t', 'a', 'driving')
    await h.reopen(1)
    backendRun = 'two'
    inputShell = undefined
    await h.attach()
    h.ptyApi.write('t', 'b', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.framesByPort[1].map(({ p }) => [p.data, p.shell])).toEqual([
      ['a', 'shell-1'],
      ['b', 'shell-1']
    ])
    expect(h.lost).toEqual([])
  } finally {
    h.cleanup()
  }
})

it('(15) keeps a paste piece without waiting for its confirmation, so later keys stay behind it', async () => {
  const h = await setupJournalHarness()
  let kept = 0
  const paste = async (): Promise<void> => {
    const piece = 'p'.repeat(16 * 1024)
    while (kept < 50 && (await h.ptyApi.writeAccepted('t', piece, 'driving'))) {
      kept++
    }
  }
  try {
    await h.attach()
    void paste()
    await vi.advanceTimersByTimeAsync(0)
    // Half of the journal's limit: a long paste never outruns the confirmations.
    expect(kept).toBe(31)
    await h.disconnect()
    expect(kept).toBe(50)
    let interrupted: boolean | undefined
    void h.ptyApi.writeAccepted('t', '\x1b[99;5u', 'driving').then((ok) => (interrupted = ok))
    await vi.advanceTimersByTimeAsync(0)
    expect(interrupted).toBeUndefined()
  } finally {
    h.cleanup()
  }
})

it('(16) reports text still waiting when its terminal exits, but not sent text or a requested stop', async () => {
  const h = await setupJournalHarness()
  const exit = (id: string) =>
    h.ports[1].backendSide.postMessage({ t: 'pty', c: 'pty:exit', p: { id, code: 0 } })
  try {
    for (const id of ['waiting', 'stopped']) {
      await h.attach(id)
    }
    await h.disconnect()
    h.ptyApi.write('waiting', 'k', 'driving')
    h.ptyApi.write('stopped', 'k', 'driving')
    await h.reopen(1)
    await h.attach('sent')
    h.ptyApi.write('sent', 'k', 'driving')
    const stopped = h.ptyApi.kill('stopped')
    for (const id of ['stopped', 'sent', 'waiting', 'waiting']) {
      exit(id)
    }
    await stopped
    await vi.advanceTimersByTimeAsync(0)
    expect(h.lost).toEqual(['waiting'])
  } finally {
    h.cleanup()
  }
})
