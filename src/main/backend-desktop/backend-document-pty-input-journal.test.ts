import type { InputAck, NumberedInput } from '#shared/terminal/input/numbered-input'
import type { Session } from '../daemon/sessions/session'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createMockPortPair } from './backend-document-port-test-harness'

type WriteFrame = { c: string; p: NumberedInput & { data: string } }

async function setupJournalHarness() {
  vi.resetModules()
  vi.useFakeTimers()
  const ports = [createMockPortPair(), createMockPortPair(), createMockPortPair()]
  const incarnations = ['one', 'two', 'three']
  let portIndex = 0
  const ipc = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    invoke: async (_channel: string, args?: { sessionId?: string }): Promise<unknown> => ({
      id: args?.sessionId ?? 't',
      inputShell: 'shell-1'
    })
  })
  vi.stubGlobal('addEventListener', ipc.on.bind(ipc))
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

  const framesByPort = ports.map((pair) => {
    const frames: WriteFrame[] = []
    pair.backendSide.toBackendPort().onMessage((frame) => {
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

  const settle = (index: number, ack: InputAck): void => {
    ports[index].backendSide.postMessage({
      t: 'pty',
      c: 'pty:inputSettled',
      p: { id: 't', ...ack }
    })
  }

  const apply = (frame: WriteFrame, onReply?: (ack: InputAck) => void): void => {
    writeNumberedSessionInput(session, frame.p.data, frame.p, onReply ?? (() => {}))
  }

  const attach = () => ptyApi.spawn({ cols: 80, rows: 24, sessionId: 't' })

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
