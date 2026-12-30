import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { vi } from 'vitest'
import { createPluginWorkerRuntime } from '../child-runtime/plugin-host-runtime'
import type { PluginChatListener } from './plugin-worker-chat-connections'

export const EXIT_DELAY_MS = 200

// Both real halves of the channel, joined in this process; only the process itself is fake.
class FakeWorkerProcess extends EventEmitter {
  // Above any real pid, so ending its process group reaches nothing.
  pid = 2 ** 31 - 2
  connected = true
  stdout = new PassThrough()
  stderr = new PassThrough()
  private readonly runtime = createPluginWorkerRuntime({
    send: (message) => {
      const copy = structuredClone(message)
      queueMicrotask(() => this.connected && this.emit('message', copy))
    },
    importModule: async () => ({ default: worker.activate, deactivate: worker.deactivate }),
    exit: (code) => this.leave(code)
  })
  // A real process still runs for a while after it was told to end.
  kill = vi.fn(() => {
    setTimeout(() => this.leave(null), EXIT_DELAY_MS)
    return true
  })
  sent: { kind: string; id: number }[] = []
  send(message: { kind: string; id: number }): boolean {
    const copy = structuredClone(message)
    this.sent.push(copy)
    queueMicrotask(() => void this.runtime.handleMessage(copy))
    return true
  }
  private leave(code: number | null): void {
    if (this.connected) {
      this.connected = false
      this.emit('exit', code)
    }
  }
}

export type WorkerApi = {
  chat: { register(id: string, app: { connect: PluginConnect; signIn?: PluginSignIn }): void }
  host: { call(method: string, params: unknown): Promise<unknown> }
}

export const worker: {
  process: FakeWorkerProcess | null
  activate: (orca: WorkerApi) => void
  deactivate: () => unknown
} = { process: null, activate: () => undefined, deactivate: () => undefined }

/** What takes the place of `fork`. */
export function forkWorker(): FakeWorkerProcess {
  worker.process = new FakeWorkerProcess()
  return worker.process
}

export type PluginChat = {
  received: (message: unknown) => Promise<void>
  status: (report: unknown) => Promise<void>
  pressed: (press: unknown) => Promise<unknown>
  chatChanged: (change: unknown) => Promise<void>
}
export type PluginConnect = (input: { chat: PluginChat; signal: AbortSignal }) => unknown

export type PluginSignIn = (input: {
  fields: Record<string, string>
  show: (step: unknown) => Promise<void>
  ask: (question: unknown) => Promise<{ values: Record<string, string> }>
  signal: AbortSignal
}) => unknown

export const ME = { me: { id: 'scout' }, limits: { text: { max: 4000 } } }
export const POST = { id: '7c1f', chat: 'ops', text: 'Hello Maya' }
export const message = (id: string, chat = 'ops') => ({
  id,
  chat: { id: chat, kind: 'group' },
  sender: { id: 'maya' },
  text: `question ${id}`,
  addressed: 'me',
  forwarded: []
})

export async function startWorker(activate: (orca: WorkerApi) => void, holdsConnection: boolean) {
  // Only now: it loads what the test puts in the place of `fork`.
  const { startPluginWorker } = await import('./plugin-host-process')
  worker.activate = activate
  const hostCalls: string[] = []
  const lines: string[] = []
  const handle = await startPluginWorker({
    pluginId: 'acme.my-app',
    rootDir: '/plugins/acme.my-app',
    mainEntry: 'main.js',
    entryPath: '/app/plugin-host-entry.js',
    grantedCapabilities: [],
    holdsConnection,
    executeHostCall: async (method) => {
      hostCalls.push(method)
      return { ok: true, value: null }
    },
    log: (_level, line) => lines.push(line)
  })
  return { handle, hostCalls, lines }
}

export async function start(connect: PluginConnect, token = 'xoxo-secret') {
  const { handle, lines } = await startWorker(
    (orca) => orca.chat.register('my-app', { connect }),
    true
  )
  const events: string[] = []
  const listener: PluginChatListener = {
    received: async (incoming) => void events.push(incoming.id),
    moved: async (from, to) => {
      // Takes a while, so that the answer to the post would overtake it.
      for (let turn = 0; turn < 20; turn++) {
        await Promise.resolve()
      }
      events.push(`${from} is ${to}`)
    },
    grew: async ({ id }, hasGrown) => void (hasGrown && events.push(`${id} has grown`)),
    pressed: async ({ button }) => ({ note: `pressed ${button}` }),
    refused: ({ chat, why }) => void events.push(`refused ${why} in ${chat}`),
    status: (report) => void events.push(report.state),
    ended: (reason) => void events.push(`ended: ${reason}`)
  }
  return {
    handle,
    events,
    lines,
    listener,
    connect: (signal?: AbortSignal) =>
      handle.chat!.connect({
        app: 'my-app',
        account: 'account-1',
        login: { token },
        secretKeys: ['token'],
        signal,
        listener
      })
  }
}

export const settle = () => vi.advanceTimersByTimeAsync(0)
