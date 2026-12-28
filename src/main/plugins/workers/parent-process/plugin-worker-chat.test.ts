import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPluginWorkerRuntime } from '../child-runtime/plugin-host-runtime'
import { startPluginWorker } from './plugin-host-process'
import type { PluginChatListener } from './plugin-worker-chat-connections'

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
      queueMicrotask(() => this.emit('message', copy))
    },
    importModule: async () => ({ default: worker.activate, deactivate: worker.deactivate }),
    exit: (code) => this.leave(code)
  })
  kill = vi.fn(() => {
    this.leave(null)
    return true
  })
  send(message: unknown): boolean {
    const copy = structuredClone(message)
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

type WorkerApi = {
  chat: { register(id: string, app: { connect: PluginConnect }): void }
  host: { call(method: string, params: unknown): Promise<unknown> }
}

const worker = vi.hoisted(() => {
  const state: {
    process: { kill: unknown } | null
    activate: (orca: WorkerApi) => void
    deactivate: () => unknown
  } = { process: null, activate: () => undefined, deactivate: () => undefined }
  return state
})

vi.mock('node:child_process', () => ({
  fork: () => {
    const process = new FakeWorkerProcess()
    worker.process = process
    return process
  }
}))

vi.mock('../../../pty/process-retirement/windows-process-tree-kill', () => ({
  terminateWindowsProcessTree: async () => true
}))

type PluginChat = {
  received: (message: unknown) => Promise<void>
  status: (report: unknown) => Promise<void>
}
type PluginConnect = (input: { chat: PluginChat; signal: AbortSignal }) => unknown

const ME = { me: { id: 'scout' }, limits: { text: { max: 4000 } } }
const POST = { id: '7c1f', chat: 'ops', text: 'Hello Maya' }
const message = (id: string, chat = 'ops') => ({
  id,
  chat: { id: chat, kind: 'group' },
  sender: { id: 'maya' },
  text: `question ${id}`,
  addressed: 'me'
})

async function startWorker(activate: (orca: WorkerApi) => void, holdsConnection: boolean) {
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

async function start(connect: PluginConnect) {
  const { handle, lines } = await startWorker(
    (orca) => orca.chat.register('my-app', { connect }),
    true
  )
  const events: string[] = []
  const listener: PluginChatListener = {
    received: async (incoming) => void events.push(incoming.id),
    status: (report) => void events.push(report.state),
    ended: (reason) => void events.push(`ended: ${reason}`)
  }
  return {
    handle,
    events,
    lines,
    listener,
    connect: () =>
      handle.chat!.connect({
        app: 'my-app',
        account: 'account-1',
        login: { token: 'xoxo-secret' },
        secretKeys: ['token'],
        listener
      })
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('orca.chat between Orca and a plugin', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // A post Orca wrongly believes sent is lost; one it wrongly repeats shows up twice.
  it('never takes a doubtful answer to a post for a success', async () => {
    const answers: (() => unknown)[] = [
      () => ({ kind: 'done', id: 'p1', color: 'blue' }),
      () => ({ kind: 'done', id: 'x'.repeat(600) }),
      () => ({ kind: 'later', afterMs: Number.NaN }),
      () => ({ kind: 'never', why: 'moon phase' }),
      () => ({ kind: 'delivered', id: 'p1' }),
      () => undefined,
      () => Promise.reject(new Error('refused https://chat.example.com/xoxo-secret/send')),
      () => new Promise(() => undefined)
    ]
    const { connect, lines } = await start(() => ({
      ...ME,
      send: () => answers.shift()!(),
      close: () => undefined
    }))
    const connection = await connect()
    expect(await connection.send(POST)).toEqual({ kind: 'done', id: 'p1' })
    expect(await connection.send(POST)).toEqual({ kind: 'done' })
    expect(await connection.send(POST)).toEqual({ kind: 'later' })
    expect(await connection.send(POST)).toEqual({ kind: 'never', why: 'refused' })
    expect(await connection.send(POST)).toEqual({ kind: 'unknown' })
    expect(await connection.send(POST)).toEqual({ kind: 'unknown' })
    expect(await connection.send(POST)).toEqual({ kind: 'unknown' })
    expect(lines.join('\n')).not.toContain('xoxo-secret')

    const hanging = connection.send(POST)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await hanging).toEqual({ kind: 'unknown' })
  })

  // Getting past a message that was not saved would lose it: the app is told only the last one.
  it('keeps the order of a chat and takes nothing after a message it could not save', async () => {
    let chat!: PluginChat
    const { connect, listener, events } = await start((input) => {
      chat = input.chat
      return { ...ME, send: () => undefined, close: () => undefined }
    })
    const slow = Promise.withResolvers<void>()
    listener.received = async ({ id }) => {
      events.push(id)
      if (id === 'a1') {
        await slow.promise
      }
      if (id === 'a2') {
        throw new Error('disk full')
      }
    }
    const connection = await connect()
    connection.start()
    const outcomes = Promise.allSettled([
      chat.received(message('a1')),
      chat.received(message('a2')),
      chat.received(message('a3')),
      chat.received(message('b1', 'design'))
    ])
    await settle()
    expect(events).toEqual(['a1', 'b1'])
    slow.resolve()
    expect((await outcomes).map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
      'rejected',
      'fulfilled'
    ])
    await expect(chat.received(message('b2', 'design'))).rejects.toThrow('closed')
    expect(events).toEqual(['a1', 'b1', 'a2', 'ended: a message could not be taken: disk full'])
  })

  it('holds messages until Orca knows the bot, and answers a status at once', async () => {
    const { connect, events } = await start(async ({ chat }) => {
      void chat.received(message('early'))
      await chat.status({ state: 'ok' })
      return { ...ME, send: () => undefined, close: () => undefined }
    })
    const connection = await connect()
    await settle()
    expect(events).toEqual(['ok'])
    connection.start()
    await settle()
    expect(events).toEqual(['ok', 'early'])
  })

  // One wrong message must neither stop the chat nor be read as more than it is.
  it('refuses a wrong message, and reads unknown words as the careful choice', async () => {
    let chat!: PluginChat
    const { connect, listener, lines } = await start((input) => {
      chat = input.chat
      return { ...ME, send: () => undefined, close: () => undefined }
    })
    const taken: unknown[] = []
    listener.received = async (incoming) => void taken.push(incoming)
    listener.status = (report) => void taken.push(report)
    const connection = await connect()
    connection.start()
    await expect(chat.received({ ...message('m1'), id: 7 })).rejects.toThrow('id')
    await expect(
      chat.received({ ...message('m2'), text: 'x'.repeat(256 * 1024 + 1) })
    ).rejects.toThrow('text')
    expect(lines).toHaveLength(2)
    await chat.received({
      ...message('m3'),
      chat: { id: 'ops', kind: 'channel' },
      addressed: 'team',
      mood: 'good'
    })
    await chat.status({ state: 'banned' })
    expect(taken).toEqual([
      { ...message('m3'), chat: { id: 'ops', kind: 'group' }, addressed: 'nobody' },
      { state: 'blocked' }
    ])
  })

  // Two connections of one login answer twice, or the app throws one of them out for good.
  it('closes what a connect that was given up opens after all', async () => {
    const opened = Promise.withResolvers<unknown>()
    const close = vi.fn()
    let signal!: AbortSignal
    const { connect } = await start((input) => {
      signal = input.signal
      return opened.promise
    })
    const connecting = connect().catch((error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(signal.aborted).toBe(true)
    opened.resolve({ ...ME, send: () => undefined, close })
    expect(await connecting).toContain('timed out')
    expect(close).toHaveBeenCalledTimes(1)
    expect(worker.process?.kill).not.toHaveBeenCalled()
  })

  it.each(['connect', 'close'])('ends the process of a plugin whose %s hangs', async (hangs) => {
    const never = () => new Promise(() => undefined)
    const { connect } = await start(
      hangs === 'connect' ? never : () => ({ ...ME, send: () => undefined, close: never })
    )
    const done = connect().then(
      (connection) => connection.close(),
      () => undefined
    )
    await vi.advanceTimersByTimeAsync(hangs === 'connect' ? 65_000 : 5_000)
    await done
    expect(worker.process?.kill).toHaveBeenCalledTimes(1)
  })

  // Turned off means off: no order may come in any more, and nothing may stay signed in.
  it('takes nothing more and closes every connection when the plugin is stopped', async () => {
    const steps: string[] = []
    worker.deactivate = () => steps.push('deactivated')
    const { connect, handle, events } = await start(({ chat }) => {
      return {
        ...ME,
        send: () => undefined,
        close: async () => {
          await chat.received(message('late')).catch(() => steps.push('refused'))
          await chat.status({ state: 'disconnected' })
          steps.push('closed')
        }
      }
    })
    const first = await connect()
    const second = await connect()
    first.start()
    second.start()
    await handle.dispose()
    expect(steps).toEqual(['refused', 'refused', 'closed', 'closed', 'deactivated'])
    expect(events).toEqual(['ended: the plugin was stopped', 'ended: the plugin was stopped'])
    expect(await first.send(POST)).toEqual({ kind: 'later' })
  })

  it('gives a plugin that holds no connection neither orca.chat nor its calls', async () => {
    const seen: boolean[] = []
    const { handle, hostCalls } = await startWorker((orca) => {
      seen.push('chat' in orca)
      void orca.host.call('chat.received', {})
    }, false)
    expect(seen).toEqual([false])
    expect(handle.chat).toBeUndefined()
    expect(hostCalls).toEqual(['chat.received'])
  })
})
