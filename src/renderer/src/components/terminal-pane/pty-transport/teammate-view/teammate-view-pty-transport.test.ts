import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTeammateViewPtyTransport } from './teammate-view-pty-transport'
import { TERMINAL_PREVIEW_RESYNC_RETRY_MS } from '../../../../../../shared/terminal/replay/terminal-preview'

function previewApi() {
  return {
    connect: vi.fn(
      async (): Promise<{
        snapshot: {
          data: string
          cols: number
          rows: number
          scrollbackAnsi?: string
          pendingEscapeTailAnsi?: string
        }
        replay: { data: string }[]
        resyncRequired?: boolean
      }> => ({ snapshot: { data: '$ ', cols: 80, rows: 24 }, replay: [] })
    ),
    input: vi.fn(async () => undefined),
    fit: vi.fn(async () => undefined),
    ack: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    onData: vi.fn(
      (_listener: (payload: { type: 'resync'; ptyId: string }) => void) => () => undefined
    )
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a teammate's terminal in the owner's view", () => {
  it('claims this pane size only on driving input, never spawns, and releases on leave', async () => {
    const api = previewApi()
    vi.stubGlobal('window', { api: { terminalPreview: api } })
    const transport = createTeammateViewPtyTransport()
    const onConnect = vi.fn()
    transport.attach({ existingPtyId: 'pty-9', cols: 120, rows: 40, callbacks: { onConnect } })
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalled())

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connect throws before reading its options.
    expect(() => transport.connect({ cols: 80, rows: 24 } as never)).toThrow(
      'teammate_view_attach_only'
    )
    transport.resize(100, 30)
    transport.sendInputImmediate?.('\x1b[?1;2c')
    transport.sendInput('\x1b[I', 'query-reply')
    expect(api.fit).not.toHaveBeenCalled()
    expect(api.input).toHaveBeenCalledTimes(2)

    transport.sendInput('l', 'driving')
    expect(api.fit).toHaveBeenCalledOnce()
    expect(api.fit).toHaveBeenCalledWith('pty-9', 100, 30)

    transport.detach?.()
    expect(api.unsubscribe).toHaveBeenCalledWith('pty-9')
  })

  it('reads a busy terminal again when its output overflowed the first read, and stops on leave', async () => {
    vi.useFakeTimers()
    try {
      const api = previewApi()
      api.connect
        .mockResolvedValueOnce({
          snapshot: { data: '$ ', cols: 80, rows: 24 },
          replay: [],
          resyncRequired: true
        })
        .mockResolvedValueOnce({
          snapshot: { data: '$ ', cols: 80, rows: 24 },
          replay: [],
          resyncRequired: true
        })
      vi.stubGlobal('window', { api: { terminalPreview: api } })
      const transport = createTeammateViewPtyTransport()
      const onReplayData = vi.fn()
      transport.attach({ existingPtyId: 'pty-9', cols: 120, rows: 40, callbacks: { onReplayData } })
      await vi.advanceTimersByTimeAsync(0)
      expect(api.connect).toHaveBeenCalledOnce()

      await vi.advanceTimersByTimeAsync(TERMINAL_PREVIEW_RESYNC_RETRY_MS)
      expect(api.connect).toHaveBeenCalledTimes(2)
      expect(onReplayData).toHaveBeenCalledTimes(2)

      transport.detach?.()
      await vi.advanceTimersByTimeAsync(TERMINAL_PREVIEW_RESYNC_RETRY_MS * 2)
      expect(api.connect).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps retrying when a resync event arrives during a pending resyncRequired retry', async () => {
    vi.useFakeTimers()
    try {
      const api = previewApi()
      const dataListeners: ((payload: { type: 'resync'; ptyId: string }) => void)[] = []
      api.onData.mockImplementation((listener) => {
        dataListeners.push(listener)
        return () => undefined
      })
      api.connect
        .mockResolvedValueOnce({
          snapshot: { data: '$ ', cols: 80, rows: 24 },
          replay: [],
          resyncRequired: true
        })
        .mockResolvedValueOnce({
          snapshot: { data: '$ ', cols: 80, rows: 24 },
          replay: [],
          resyncRequired: true
        })
        .mockResolvedValueOnce({
          snapshot: { data: '$ ok', cols: 80, rows: 24 },
          replay: []
        })
      vi.stubGlobal('window', { api: { terminalPreview: api } })
      const transport = createTeammateViewPtyTransport()
      transport.attach({ existingPtyId: 'pty-9', cols: 120, rows: 40, callbacks: {} })
      await vi.advanceTimersByTimeAsync(0)
      expect(api.connect).toHaveBeenCalledTimes(1)

      // Resync event arrives before the first retry fires, and its connect also needs a resync.
      dataListeners[0]?.({ type: 'resync', ptyId: 'pty-9' })
      await vi.advanceTimersByTimeAsync(0)
      expect(api.connect).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(TERMINAL_PREVIEW_RESYNC_RETRY_MS)
      expect(api.connect).toHaveBeenCalledTimes(3)
      transport.detach?.()
    } finally {
      vi.useRealTimers()
    }
  })

  it('passes pendingEscapeTailAnsi in replay metadata rather than appending it to replay data', async () => {
    const api = previewApi()
    api.connect.mockResolvedValueOnce({
      snapshot: {
        scrollbackAnsi: 'prev\r\n',
        data: '$ ',
        cols: 80,
        rows: 24,
        pendingEscapeTailAnsi: '\x1b[38;5;'
      },
      replay: [{ data: '196mred' }]
    })
    vi.stubGlobal('window', { api: { terminalPreview: api } })
    const transport = createTeammateViewPtyTransport()
    const onReplayData = vi.fn()
    const onData = vi.fn()
    transport.attach({
      existingPtyId: 'pty-9',
      cols: 80,
      rows: 24,
      callbacks: { onReplayData, onData }
    })
    await vi.waitFor(() => expect(onReplayData).toHaveBeenCalledOnce())

    expect(onReplayData).toHaveBeenCalledWith(
      'prev\r\n$ ',
      expect.objectContaining({
        clearBeforeReplay: true,
        pendingEscapeTailAnsi: '\x1b[38;5;'
      })
    )
    expect(onData).toHaveBeenCalledWith('196mred')
    transport.detach?.()
  })
})
