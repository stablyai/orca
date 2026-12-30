import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { mountFixture } from '../../test-support/mount-fixture'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useTerminalHostSettings } from './use-terminal-host-settings'

type HookValue = ReturnType<typeof useTerminalHostSettings>

function createFakeHostClient(initial: Record<string, unknown>) {
  let settings = { ...initial }
  let streamListener: ((payload: unknown) => void) | undefined
  let pendingReads: Array<(reply: RpcResponse) => void> = []
  let deferReads = false
  let requestCount = 0

  const makeReply = (value: Record<string, unknown>): RpcResponse => ({
    ok: true,
    id: `req-${requestCount}`,
    result: { settings: value }
  })

  const client = mountFixture<RpcClient>({
    sendRequest: vi.fn((method: string): Promise<RpcResponse> => {
      if (method !== 'settings.get') {
        return Promise.resolve({
          ok: false,
          id: 'err',
          error: { code: 'METHOD_NOT_FOUND', message: 'unexpected' }
        })
      }
      requestCount += 1
      if (deferReads) {
        return new Promise<RpcResponse>((resolve) => {
          pendingReads.push(resolve)
        })
      }
      return Promise.resolve(makeReply(settings))
    }),
    subscribe: vi.fn((method: string, _params: unknown, onData: (payload: unknown) => void) => {
      if (method === 'runtime.clientEvents.subscribe') {
        streamListener = onData
      }
      return () => {
        if (streamListener === onData) {
          streamListener = undefined
        }
      }
    }),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1_000,
    getGeneration: () => 1,
    onStateChange: () => () => {}
  })

  return {
    client,
    getRequestCount: () => requestCount,
    setSettings: (next: Record<string, unknown>) => {
      settings = { ...next }
    },
    emit: (payload: unknown) => {
      streamListener?.(payload)
    },
    setDeferReads: (defer: boolean) => {
      deferReads = defer
    },
    resolveRead: (index: number, value: Record<string, unknown>) => {
      const resolve = pendingReads[index]
      if (!resolve) {
        throw new Error(`No pending read at index ${index}`)
      }
      resolve(makeReply(value))
    },
    pendingCount: () => pendingReads.length,
    clearPending: () => {
      pendingReads = []
    }
  }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useTerminalHostSettings live updates', () => {
  const renderers: ReactTestRenderer[] = []

  afterEach(async () => {
    await act(async () => {
      for (const renderer of renderers.splice(0)) {
        renderer.unmount()
      }
    })
  })

  function mount(client: RpcClient) {
    let latest!: HookValue
    const connection = mountFixture<MobileSessionGroups['connection']>({
      client,
      connState: 'connected'
    })
    function Harness() {
      latest = useTerminalHostSettings({ connection })
      return null
    }
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(createElement(Harness))
    })
    renderers.push(renderer)
    return () => latest
  }

  it('re-reads on settingsChanged and non-joined ready without reconnect, and ignores stale reads', async () => {
    const host = createFakeHostClient({
      terminalScrollbackRows: 1000,
      terminalWordSeparator: ' ()[]{}',
      terminalScrollOnUserInput: true
    })
    const get = mount(host.client)
    await flush()

    expect(get().terminalScrollOnUserInput).toBe(true)
    expect(get().terminalHostSettings?.scrollbackRows).toBe(1000)

    // Initial stream ready triggers a catch-up read once; unrelated keys do not.
    await act(async () => {
      host.emit({ type: 'ready', subscriptionId: 'sub-1' })
    })
    await flush()
    const countAfterReady = host.getRequestCount()

    await act(async () => {
      host.emit({ type: 'settingsChanged', keys: ['theme'] })
    })
    await flush()
    expect(host.getRequestCount()).toBe(countAfterReady)

    // Desktop toggles Scroll to Bottom on Input off while the phone stays connected.
    host.setSettings({
      terminalScrollbackRows: 1000,
      terminalWordSeparator: ' ()[]{}',
      terminalScrollOnUserInput: false
    })
    await act(async () => {
      host.emit({ type: 'settingsChanged', keys: ['terminalScrollOnUserInput'] })
    })
    await flush()

    expect(get().terminalScrollOnUserInput).toBe(false)
    expect(get().terminalHostSettings?.scrollOnUserInput).toBe(false)

    // Replayed ready (after stream reopen) catches up missed changes.
    host.setSettings({
      terminalScrollbackRows: 2500,
      terminalWordSeparator: ' ',
      terminalScrollOnUserInput: false
    })
    await act(async () => {
      host.emit({ type: 'ready', subscriptionId: 'sub-2' })
    })
    await flush()

    expect(get().terminalHostSettings).toEqual({
      scrollbackRows: 2500,
      wordSeparator: ' ',
      scrollOnUserInput: false
    })

    // A slower earlier read must not overwrite a newer settingsChanged read.
    host.clearPending()
    host.setDeferReads(true)
    await act(async () => {
      host.emit({ type: 'settingsChanged', keys: ['terminalScrollOnUserInput'] })
    })
    await act(async () => {
      host.emit({ type: 'settingsChanged', keys: ['terminalScrollOnUserInput'] })
    })
    expect(host.pendingCount()).toBe(2)

    await act(async () => {
      host.resolveRead(1, {
        terminalScrollbackRows: 2500,
        terminalWordSeparator: ' ',
        terminalScrollOnUserInput: true
      })
    })
    await flush()
    expect(get().terminalScrollOnUserInput).toBe(true)

    await act(async () => {
      host.resolveRead(0, {
        terminalScrollbackRows: 2500,
        terminalWordSeparator: ' ',
        terminalScrollOnUserInput: false
      })
    })
    await flush()
    expect(get().terminalScrollOnUserInput).toBe(true)
  })
})
