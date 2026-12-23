import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handlers, listeners, registry } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload: unknown) => unknown>(),
  listeners: new Map<string, (event: unknown, payload: unknown) => void>(),
  registry: {
    attachLegacyRelayPane: vi.fn(),
    closeLegacyRelayPane: vi.fn(async () => ({ status: 'closed' })),
    detachLegacyRelayPane: vi.fn(),
    isLegacyRelayBridgedPty: vi.fn(() => true),
    legacyRelayBridgedPanes: vi.fn(() => []),
    resizeLegacyRelayPane: vi.fn(),
    setLegacyRelayOutputPaused: vi.fn(),
    writeLegacyRelayPane: vi.fn()
  }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) =>
      handlers.set(channel, handler),
    on: (channel: string, listener: (event: unknown, payload: unknown) => void) =>
      listeners.set(channel, listener),
    removeHandler: (channel: string) => handlers.delete(channel),
    removeAllListeners: (channel: string) => listeners.delete(channel)
  }
}))
vi.mock('./legacy-relay-bridge-loaded', () => ({
  isLegacyRelayBridgedPty: registry.isLegacyRelayBridgedPty,
  loadedLegacyRelayBridge: () => registry,
  loadLegacyRelayBridge: async () => registry
}))

import { LEGACY_RELAY_BRIDGE_CHANNELS as CHANNELS } from '../../../../shared/remote-runtime/relay/legacy-relay-bridge-contract'
import { registerLegacyRelayBridgeIpc } from './legacy-relay-bridge-ipc'

const PTY_ID = 'ssh-pty-a'

describe('legacy relay bridge IPC reattach repaint', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    registerLegacyRelayBridgeIpc({})
  })

  afterEach(() => vi.useRealTimers())

  const attach = (): Promise<unknown> =>
    Promise.resolve(handlers.get(CHANNELS.attach)!({}, { ptyId: PTY_ID }))
  const resize = (cols: number, rows: number): void =>
    listeners.get(CHANNELS.resize)!({}, { ptyId: PTY_ID, cols, rows })

  it("redraws the program after a viewer's reattach over the legacy raw tail (#49632)", async () => {
    registry.attachLegacyRelayPane.mockResolvedValue({
      status: 'attached',
      replay: 'tail',
      acquisitionId: 1
    })
    await attach()
    // The size is not known yet: the viewer's first resize carries it, then the redraw follows.
    resize(100, 30)
    vi.runAllTimers()
    expect(registry.resizeLegacyRelayPane.mock.calls).toEqual([
      [PTY_ID, 100, 30],
      [PTY_ID, 100, 29],
      [PTY_ID, 100, 30]
    ])

    // A later reattach at a known size redraws at once.
    registry.resizeLegacyRelayPane.mockClear()
    await attach()
    vi.runAllTimers()
    expect(registry.resizeLegacyRelayPane.mock.calls).toEqual([
      [PTY_ID, 100, 29],
      [PTY_ID, 100, 30]
    ])
  })

  it('does not redraw a terminal that did not attach or was closed', async () => {
    resize(80, 24)
    registry.resizeLegacyRelayPane.mockClear()
    registry.attachLegacyRelayPane.mockResolvedValue({ status: 'not-bridged' })
    await attach()
    await handlers.get(CHANNELS.close)!({}, { ptyId: PTY_ID })
    registry.attachLegacyRelayPane.mockResolvedValue({
      status: 'attached',
      replay: '',
      acquisitionId: 2
    })
    await attach()
    vi.runAllTimers()
    expect(registry.resizeLegacyRelayPane).not.toHaveBeenCalled()
  })
})
