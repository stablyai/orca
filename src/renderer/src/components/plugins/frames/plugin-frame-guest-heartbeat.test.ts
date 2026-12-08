import { buildSync } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readPanelPongId } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import {
  PLUGIN_FRAME_IPC_CHANNEL,
  PLUGIN_FRAME_TRANSPORT_GLOBAL
} from '../../../../../shared/plugins/frames/plugin-frame-guest'
import { pluginEvent } from '../../../../../shared/plugins/frames/plugin-protocol'
import {
  createPanelWatchdog,
  PANEL_HIDDEN_WATCHDOG_TIMING
} from '../../right-sidebar/plugin-panels/health/plugin-panel-watchdog'

vi.mock('../../../lib/window-activity/window-park-visibility', () => ({
  getWindowParkVisible: () => true,
  subscribeWindowParkVisibility: () => () => {}
}))

const preloadSource = buildSync({
  entryPoints: [
    fileURLToPath(new URL('../../../../../preload/plugin-frame-guest.ts', import.meta.url))
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  write: false
}).outputFiles[0].text

function guest(onSend: (message: unknown) => void = () => {}) {
  const messages: unknown[] = []
  let receive: ((event: unknown, message: unknown) => void) | undefined
  const pageWindow: Record<string, unknown> = { addEventListener: () => {} }
  runInNewContext(preloadSource, {
    window: pageWindow,
    document: { contentType: 'text/html' },
    Date,
    TextEncoder,
    queueMicrotask,
    navigator: { userActivation: { isActive: false } },
    process: { isMainFrame: true },
    require: () => ({
      ipcRenderer: {
        sendToHost: (channel: string, message: unknown) => {
          expect(channel).toBe(PLUGIN_FRAME_IPC_CHANNEL)
          messages.push(message)
          onSend(message)
        },
        on: (_channel: string, listener: typeof receive) => {
          receive = listener
        }
      },
      contextBridge: {
        executeInMainWorld: (script: { func: (...args: unknown[]) => void; args: unknown[] }) =>
          script.func(...script.args)
      }
    })
  })
  const transport: {
    send: (message: unknown) => void
    subscribe: (listener: (message: unknown) => void) => void
  } = Object.getOwnPropertyDescriptor(pageWindow, PLUGIN_FRAME_TRANSPORT_GLOBAL)?.value
  transport.subscribe(() => {})
  return {
    send: transport.send,
    receive: (message: unknown) => receive?.({}, message),
    messages
  }
}

function exhaustBudget(frame: ReturnType<typeof guest>): void {
  for (let index = 0; index < 601; index += 1) {
    frame.send(pluginEvent('traffic', index))
  }
  expect(frame.messages).toHaveLength(600)
  frame.messages.length = 0
}

afterEach(() => vi.useRealTimers())

describe.each([
  { state: 'hidden', timing: PANEL_HIDDEN_WATCHDOG_TIMING, deadlineMs: 30_000 },
  { state: 'visible', timing: undefined, deadlineMs: 5_000 }
])('$state guest heartbeat', ({ timing, deadlineMs }) => {
  it('keeps a responsive page after its ordinary send budget is exhausted', () => {
    vi.useFakeTimers()
    let evicted = false
    const frame = guest((message) => {
      const id = readPanelPongId(message)
      if (id !== null) {
        watchdog.handlePong(id)
      }
    })
    const watchdog = createPanelWatchdog({
      sendPing: (id) => frame.receive(pluginEvent('ping', id)),
      onUnresponsive: () => {
        evicted = true
      }
    })
    exhaustBudget(frame)
    watchdog.start(timing)
    frame.send(pluginEvent('pong', 0))
    vi.advanceTimersByTime(deadlineMs)
    expect(evicted).toBe(false)
    watchdog.stop()
  })

  it('still evicts a page that does not answer the host ping', () => {
    vi.useFakeTimers()
    let evicted = false
    const frame = guest((message) => {
      const id = readPanelPongId(message)
      if (id !== null) {
        watchdog.handlePong(id)
      }
    })
    const watchdog = createPanelWatchdog({
      sendPing: (id) => frame.receive(pluginEvent('ping', id)),
      onUnresponsive: () => {
        evicted = true
      }
    })
    exhaustBudget(frame)
    watchdog.start(timing)
    vi.advanceTimersByTime(deadlineMs - 1)
    expect(evicted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(evicted).toBe(true)
    watchdog.stop()
  })
})

it('allows only one canonical pong per outstanding host ping outside the send budget', () => {
  vi.useFakeTimers()
  const frame = guest()
  exhaustBudget(frame)
  frame.send(pluginEvent('pong', 7))
  frame.send(pluginEvent('ping', 7))
  for (const message of [
    { orca: 2, kind: 'evt', event: 'ping', payload: 7 },
    { orca: 1, kind: 'req', event: 'ping', payload: 7 },
    pluginEvent('ping', -1),
    pluginEvent('ping', '7'),
    pluginEvent('ping', Number.MAX_SAFE_INTEGER + 1)
  ]) {
    frame.receive(message)
    frame.send(pluginEvent('pong', 7))
  }
  expect(frame.messages).toEqual([])

  frame.receive(pluginEvent('ping', 7))
  frame.send(pluginEvent('pong', 8))
  frame.send({ orca: 2, kind: 'evt', event: 'pong', payload: 7 })
  frame.send({ orca: 1, kind: 'req', event: 'pong', payload: 7 })
  expect(frame.messages).toEqual([])
  frame.send({ orca: 1, kind: 'evt', event: 'pong', payload: 7, data: 'x'.repeat(100_000) })
  for (let index = 0; index < 1000; index += 1) {
    frame.send(pluginEvent('pong', 7))
  }
  frame.send(pluginEvent('traffic', 'still limited'))
  expect(frame.messages).toEqual([{ orca: 1, kind: 'evt', event: 'pong', payload: 7 }])

  frame.receive(pluginEvent('ping', 8))
  frame.receive(pluginEvent('ping', 9))
  frame.send(pluginEvent('pong', 8))
  frame.send(pluginEvent('pong', 9))
  expect(frame.messages).toEqual([
    { orca: 1, kind: 'evt', event: 'pong', payload: 7 },
    { orca: 1, kind: 'evt', event: 'pong', payload: 9 }
  ])
})
