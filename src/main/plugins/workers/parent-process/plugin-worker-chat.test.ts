import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginError, pluginFailure } from '#shared/plugins/frames/plugin-protocol'
import { createPluginWorkerRuntime } from '../child-runtime/plugin-host-runtime'
import { startPluginWorker } from './plugin-host-process'
import type { PluginChatListener } from './plugin-worker-chat-connections'

const EXIT_DELAY_MS = 200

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

type WorkerApi = {
  chat: { register(id: string, app: { connect: PluginConnect; signIn?: PluginSignIn }): void }
  host: { call(method: string, params: unknown): Promise<unknown> }
}

const worker = vi.hoisted(() => {
  const state: {
    process: FakeWorkerProcess | null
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
  pressed: (press: unknown) => Promise<unknown>
  chatChanged: (change: unknown) => Promise<void>
}
type PluginConnect = (input: { chat: PluginChat; signal: AbortSignal }) => unknown

type PluginSignIn = (input: {
  fields: Record<string, string>
  show: (step: unknown) => Promise<void>
  ask: (question: unknown) => Promise<{ values: Record<string, string> }>
  signal: AbortSignal
}) => unknown

const ME = { me: { id: 'scout' }, limits: { text: { max: 4000 } } }
const POST = { id: '7c1f', chat: 'ops', text: 'Hello Maya' }
const message = (id: string, chat = 'ops') => ({
  id,
  chat: { id: chat, kind: 'group' },
  sender: { id: 'maya' },
  text: `question ${id}`,
  addressed: 'me',
  forwarded: []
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

async function start(connect: PluginConnect, token = 'xoxo-secret') {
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

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('orca.chat between Orca and a plugin', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // A post Orca wrongly believes sent is lost; one it wrongly repeats shows up twice.
  it('never takes a doubtful answer to a post for a success', async () => {
    const answers: (() => unknown)[] = [
      () => ({ kind: 'done', id: 'p1', raw: { cancel: () => undefined } }),
      () => ({ kind: 'done', id: 'x'.repeat(600) }),
      () => ({ kind: 'later', afterMs: Number.NaN }),
      () => ({ kind: 'never', why: 'moon phase', text: `${'x'.repeat(995)}xoxo-secret` }),
      () => ({ kind: 'delivered', id: 'p1' }),
      () => undefined,
      () => Promise.reject(new Error('refused https://chat.example.com/xoxo-secret/send')),
      () => new Promise(() => undefined),
      () => new Promise(() => undefined)
    ]
    const { connect, events, lines } = await start(() => ({
      ...ME,
      send: () => answers.shift()!(),
      close: () => undefined
    }))
    const connection = await connect()
    expect(await connection.send(POST)).toEqual({ kind: 'done', id: 'p1' })
    expect(await connection.send(POST)).toEqual({ kind: 'done' })
    expect(await connection.send(POST)).toEqual({ kind: 'later' })
    expect(await connection.send(POST)).toEqual({
      kind: 'never',
      why: 'refused',
      text: `${'x'.repeat(995)}[hidd`
    })
    expect(await connection.send(POST)).toEqual({ kind: 'unknown' })
    expect(await connection.send(POST)).toEqual({ kind: 'unknown' })
    expect(await connection.send(POST)).toEqual({ kind: 'unknown' })
    expect(lines.join('\n')).not.toContain('xoxo-secret')

    // It must not cut off an answer that goes out meanwhile.
    const small = connection.send({ ...POST, working: true })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await small).toEqual({ kind: 'unknown' })
    expect(events).toEqual([])
    const hanging = connection.send(POST)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await hanging).toEqual({ kind: 'unknown' })
    // A stuck plugin would lose every other post the same way.
    expect(events).toEqual(['ended: a post got no answer'])
    expect(await connection.send(POST)).toEqual({ kind: 'later' })
  })

  it('ends a download with the time limit of its caller, and tells the plugin', async () => {
    let given!: AbortSignal
    const { connect, events, handle } = await start(() => ({
      ...ME,
      send: () => new Promise(() => undefined),
      close: () => undefined,
      download: (_file: unknown, signal: AbortSignal) => {
        given = signal
        return new Promise(() => undefined)
      }
    }))
    const connection = await connect()
    const over = new AbortController()
    const file = { id: 'f1', at: { chat: 'room', message: 'm1' }, path: '/nowhere', maxBytes: 1 }
    const said = connection.download(file, over.signal)
    const sent = connection.send({ ...POST, files: [{ name: 'a.png', path: '/nowhere' }] })
    // An update waits for posts, and all answers with it, but not for a file.
    const release = await handle.chat!.holdPosts()
    release()
    await vi.advanceTimersByTimeAsync(5_000)
    over.abort()
    expect(await said).toEqual({ kind: 'unknown' })
    expect(given.aborted).toBe(true)
    // A file has more time than a post, and does not end the line under an answer.
    await vi.advanceTimersByTimeAsync(115_000)
    expect(await sent).toEqual({ kind: 'unknown' })
    expect(events).toEqual([])
  })

  it('leaves out an earlier message it cannot read, and lets no update wait for the others', async () => {
    const said = Promise.withResolvers<unknown>()
    const { connect, handle } = await start(() => ({
      ...ME,
      send: () => undefined,
      close: () => undefined,
      history: () => said.promise
    }))
    const connection = await connect()
    const from = { chat: 'room', before: 'm9' }
    const told = connection.history({ ...from, limit: 20 }, new AbortController().signal)
    const release = await handle.chat!.holdPosts()
    release()
    const chat = { id: 'room', kind: 'group' }
    const message = { id: 'm1', chat, sender: { id: 'maya' }, addressed: 'nobody', forwarded: [] }
    said.resolve({
      kind: 'done',
      messages: [{ ...message, text: 7 }, { ...message, text: 'a'.repeat(3_000) }, null]
    })
    expect(await told).toMatchObject({ kind: 'done', messages: [{ text: 'a'.repeat(2_000) }] })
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

  // Else answers to one person go out while the sign that others read there waits for its turn.
  it('tells at once that a chat is a group, also from a message that waits or is refused', async () => {
    let chat!: PluginChat
    const { connect, listener } = await start((input) => {
      chat = input.chat
      return { ...ME, send: () => undefined, close: () => undefined }
    })
    const slow = Promise.withResolvers<void>()
    const [taken, grown]: unknown[][] = [[], []]
    listener.received = async ({ id }) => {
      taken!.push(id)
      await slow.promise
    }
    listener.moved = () => slow.promise
    listener.grew = async ({ id }, hasGrown) => void grown!.push([id, hasGrown])
    const connection = await connect()
    connection.start()
    const direct = (id: string) => ({ ...message(id), chat: { id: 'ops', kind: 'direct' } })
    const all = [chat.received(direct('m1')), chat.received(message('m2'))]
    await settle()
    const before = [
      ['ops', false],
      ['ops', true]
    ]
    expect([taken, grown]).toEqual([['m1'], before])
    // The bad one never gets a turn.
    const bad = { id: 'design', kind: 'supergroup', name: 7 }
    await expect(chat.received({ ...message('m3'), chat: bad })).rejects.toThrow()
    all.push(chat.chatChanged({ what: 'moved', from: 'a', chat: { id: 'b', kind: 'group' } }))
    all.push(chat.chatChanged({ what: 'grown', chat: { id: 'two', kind: 'group' } }))
    await settle()
    expect(grown!.slice(2)).toEqual([
      ['design', false],
      ['two', true]
    ])
    slow.resolve()
    await Promise.all(all)
    // Again in its turn: a first login has no account before it starts.
    expect(grown!.slice(4)).toEqual([['two', true]])
  })

  // Else what is for one person goes to a group.
  it('opens no direct chat in what the app called a group meanwhile', async () => {
    let chat!: PluginChat
    const opened = Promise.withResolvers<unknown>()
    const { connect } = await start((input) => {
      chat = input.chat
      const openDirect = () => opened.promise
      return { ...ME, send: () => undefined, close: () => undefined, openDirect }
    })
    const connection = await connect()
    connection.start()
    const asked = connection.openDirect({ person: 'maya' }, new AbortController().signal)
    const bad = { ...message('m1'), chat: { id: 'two', kind: 'group', name: 7 } }
    await expect(chat.received(bad)).rejects.toThrow()
    opened.resolve({ kind: 'done', chat: 'two' })
    expect(await asked).toMatchObject({ kind: 'never', why: 'refused' })
  })

  // Else the answer to a message from before goes to whoever joined.
  it('says before each message that waited that its chat is a group by now', async () => {
    const said: unknown[] = []
    const { connect, listener } = await start(({ chat }) => {
      const direct = { id: 'two', kind: 'direct' }
      void chat.received({ ...message('m1'), chat: direct })
      void chat
        .received({ ...message('m2'), chat: { ...direct, kind: 'group', name: 7 } })
        .catch(() => 0)
      return { ...ME, send: () => undefined, close: () => undefined }
    })
    const connection = await connect()
    await settle()
    // What it said until now was about an account that Orca did not know yet.
    listener.grew = async ({ id }, hasGrown) => void said.push([id, hasGrown])
    listener.received = async ({ id }) => void said.push(id)
    connection.start()
    await settle()
    expect(said).toEqual([['two', false], ['two', true], 'm1'])
  })

  it('keeps the order of messages that are not ready yet, and passes none after one that fails', async () => {
    const [slow, broken] = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()]
    let taken: Promise<unknown>[] = []
    const world = await start(({ chat }) => {
      taken = [chat.received(slow.promise)]
      // What comes with the new id of a chat must find it known.
      const big = { id: 'big', kind: 'group' }
      taken.push(chat.chatChanged({ what: 'moved', from: 'ops', chat: big }))
      taken.push(...[message('m2', 'big'), broken.promise, message('m4')].map(chat.received))
      return { ...ME, send: vi.fn(), close: async () => undefined }
    })
    ;(await world.connect()).start()
    slow.resolve(message('m1'))
    await expect.poll(() => world.events).toEqual(['m1', 'ops is big', 'm2'])
    broken.reject(new Error('who wrote it could not be read'))
    const results = await Promise.allSettled(taken)
    expect(results.map(({ status }) => status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'rejected',
      'rejected'
    ])
    expect(world.events).toEqual(['m1', 'ops is big', 'm2', 'disconnected'])
  })

  it('hears of a new id from the answer to a post, also while a message is not ready', async () => {
    const world = await start(async ({ chat }) => {
      void chat.received(new Promise(() => undefined))
      const moved = async () => ({ kind: 'moved', to: 'big' })
      return { ...ME, send: moved, edit: moved, close: async () => undefined }
    })
    const connection = await world.connect()
    connection.start()
    expect(await connection.send(POST)).toEqual({ kind: 'moved', to: 'big' })
    expect(world.events).toEqual(['ops is big'])
    const at = { chat: 'ops', message: '7' }
    expect(await connection.edit(at, { text: 'Hi', buttons: [] })).toEqual({
      kind: 'never',
      why: 'gone'
    })
  })

  // Else the new id counts as another group, and the move is refused for good.
  it('takes no message with a new id before that id is written down', async () => {
    let chat: PluginChat | null = null
    const world = await start((input) => {
      chat = input.chat
      const send = async () => ({ kind: 'moved', to: 'big' })
      return { ...ME, send, close: async () => undefined }
    })
    const [writing, written] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    world.listener.moved = async (_from, to) => {
      writing.resolve()
      await written.promise
      world.events.push(`${to} is written down`)
    }
    const connection = await world.connect()
    connection.start()
    const sent = connection.send(POST)
    await writing.promise
    const taken = chat!.received(message('m1', 'big'))
    await settle()
    written.resolve()
    await Promise.all([sent, taken])
    expect(world.events).toEqual(['big is written down', 'm1'])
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

  // One wrong message must not stop the chat, vanish without a word, or be read as more than it is.
  it('refuses a wrong message aloud, and reads unknown words as the careful choice', async () => {
    let chat!: PluginChat
    const { connect, listener, events } = await start((input) => {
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
    expect(events).toEqual(['refused unreadable in ops', 'refused too-long in ops'])
    // A plugin that does not look at the refusal; an unhandled one would end its process.
    void chat.received({
      ...message('m0'),
      get text() {
        throw new Error('the message was let go')
      }
    })
    await settle()
    expect(events.slice(2)).toEqual(['refused unreadable in undefined'])
    await chat.received({
      ...message('m3'),
      chat: { id: 'ops', kind: 'channel', leave: () => undefined },
      addressed: 'team'
    })
    await chat.status({ state: 'banned', text: `${'x'.repeat(995)}xoxo-secret`, raw: () => 1 })
    expect(taken).toEqual([
      { ...message('m3'), chat: { id: 'ops', kind: 'group' }, addressed: 'nobody' },
      { state: 'blocked', text: `${'x'.repeat(995)}[hidd` }
    ])
  })

  // A log is pasted into a bug report, and the owner's card may be on a shared screen.
  // Such a name could write a second line into a terminal, and two such ids could pass for one.
  it('cleans the names of a plugin, and refuses an id with something hidden in it', async () => {
    let me: { id: string; name?: string } = {
      id: 'scout',
      name: ' Scout\n  slack:T1 \u001b[31m\u202e#ops '
    }
    let chat: PluginChat | null = null
    const world = await start((input) => {
      chat = input.chat
      return { ...ME, me, send: () => undefined, close: () => undefined }
    })
    const names: (string | undefined)[] = []
    world.listener.received = async ({ sender, chat: room }) =>
      void names.push(sender.name, room.name)
    const connection = await world.connect()
    expect(connection.me.name).toBe('Scout slack:T1 [31m#ops')
    connection.start()
    const sent = message('m1')
    await chat!.received({
      ...sent,
      chat: { ...sent.chat, name: 'Launch\u2028day' },
      sender: { id: 'maya', name: '\u202e\u200b' }
    })
    expect(names).toEqual([undefined, 'Launch day'])
    await expect(chat!.received({ ...sent, sender: { id: 'maya\u200b' } })).rejects.toThrow()
    expect(world.events).toEqual(['refused unreadable in ops'])
    me = { id: 'scout\nslack:T1' }
    await expect(world.connect()).rejects.toThrow('me.id')
  })

  it('keeps a secret out of an error that comes after the connection was closed', async () => {
    const { connect, lines } = await start(() => {
      const sending = Promise.withResolvers<void>()
      return {
        ...ME,
        send: async () => {
          await sending.promise
          throw new Error('aborted https://chat.example.com/a%2Fb-secret/send with a/b-secret')
        },
        close: async () => sending.resolve()
      }
    }, 'a/b-secret')
    const connection = await connect()
    const sent = connection.send(POST)
    await settle()
    await connection.close()
    expect(await sent).toEqual({ kind: 'unknown' })
    expect(lines).toEqual([
      'my-app: send failed: aborted https://chat.example.com/[hidden]/send with [hidden]'
    ])
  })

  it.each([
    ['hidden', 'token hidden failed', 'token [hidden] failed'],
    ['  ', 'connection refused', 'connection refused'],
    // It must not look like more than one line, or read backwards.
    ['hidden', 'No\u202e\nhidden Orca', 'No [hidden] Orca'],
    [
      'de',
      'denied',
      'The plugin reported a problem. Its text is left out, because it may contain a secret.'
    ]
  ])('takes the secret %j out of a text once', async (token, text, shown) => {
    const refusal = { kind: 'never', why: 'refused', text }
    const { connect } = await start(
      () => ({ ...ME, send: () => refusal, close: () => null }),
      token
    )
    expect(await (await connect()).send(POST)).toEqual({ ...refusal, text: shown })
  })

  it('finds a secret in every way an address can carry it', async () => {
    const token = 'a:b c~d&e'
    const { connect, lines } = await start(
      () => ({
        ...ME,
        send: () => {
          const address = new URL('https://chat.example.com')
          address.password = token
          address.pathname = `/bot${token}/send`
          address.searchParams.set('key', token)
          throw new Error(`${address.href} ${encodeURIComponent(token)} ${token}`)
        },
        close: () => null
      }),
      token
    )
    await (await connect()).send(POST)
    expect(lines).toEqual([
      'my-app: send failed: https://:[hidden]@chat.example.com/bot[hidden]/send?key=[hidden] [hidden] [hidden]'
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
    const stop = new AbortController()
    const connecting = connect(stop.signal).catch((error: Error) => error.message)
    await settle()
    stop.abort()
    await settle()
    expect(signal.aborted).toBe(true)
    opened.resolve({ ...ME, send: () => undefined, close })
    expect(await connecting).toContain('cancelled')
    expect(close).toHaveBeenCalledTimes(1)
    expect(worker.process?.kill).not.toHaveBeenCalled()
  })

  const never = () => new Promise(() => undefined)
  const send = () => undefined
  /** The answer a process gives that is ending, from one that runs on. */
  const answerUnavailable = () => {
    const closing = worker.process!.sent.findLast(({ kind }) => kind === 'req')!
    worker.process!.emit('message', pluginFailure(closing.id, pluginError('unavailable', 'busy')))
    return never()
  }
  it.each<[string, PluginConnect, number]>([
    ['connect hangs', never, 65_000],
    ['close hangs', () => ({ ...ME, send, close: never }), 5_000],
    ['close fails', () => ({ ...ME, send, close: () => Promise.reject(new Error('busy')) }), 0],
    ['connection has no close', () => ({ ...ME, send }), 0],
    ['close says it is unavailable', () => ({ ...ME, send, close: answerUnavailable }), 0]
  ])('lets go of an account only once the process has ended: its %s', async (_what, open, ms) => {
    const { connect, handle } = await start(open)
    let goneBeforeExit = false
    const letGo = connect()
      .then(
        (connection) => connection.close(),
        () => undefined
      )
      .then(() => (goneBeforeExit = worker.process!.connected))
    await vi.advanceTimersByTimeAsync(ms)
    expect(worker.process?.kill).toHaveBeenCalledTimes(1)
    // The next try comes at once, while the old process still runs.
    let nextTry = 'waits'
    void connect().catch(() => (nextTry = `refused, running: ${worker.process!.connected}`))
    await vi.advanceTimersByTimeAsync(EXIT_DELAY_MS - 1)
    expect(nextTry).toBe('waits')
    await vi.advanceTimersByTimeAsync(1)
    await letGo
    expect(goneBeforeExit).toBe(false)
    expect(nextTry).toBe('refused, running: false')
    await handle.dispose()
  })

  it('sends nothing for a connect that was stopped before it began', async () => {
    const { connect } = await start(() => ({ ...ME, send, close: () => undefined }))
    await connect()
    const sent = worker.process!.sent.length
    await expect(connect(AbortSignal.abort())).rejects.toThrow('cancelled')
    expect(worker.process!.sent).toHaveLength(sent)
  })

  it('counts a close during the stopping only once the plugin is gone', async () => {
    const closing = Promise.withResolvers<void>()
    const { connect, handle } = await start(() => ({
      ...ME,
      send,
      close: () => closing.promise
    }))
    const connection = await connect()
    const stopped = handle.dispose()
    let closed = false
    void connection.close().then(() => (closed = true))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(closed).toBe(false)
    closing.resolve()
    await stopped
    await settle()
    expect(closed).toBe(true)
  })

  // A message or a sign-out that lands on the wrong account speaks for somebody else.
  it('answers a press only for an open connection, and lets no message hold it up', async () => {
    let chat!: PluginChat
    const { connect, listener } = await start((input) => {
      ;({ chat } = input)
      return { ...ME, send: () => ({ kind: 'done' }), close: () => undefined }
    })
    const connection = await connect()
    const press = { id: 'k1', at: { chat: 'ops', message: 'p1' }, button: 'a-0', sender: ME.me }
    const early = vi.fn()
    void chat.pressed(press).then(early)
    await settle()
    expect(early).not.toHaveBeenCalled()
    listener.received = () => new Promise(() => {})
    void chat.received(message('q1'))
    connection.start()
    await settle()
    expect(early).toHaveBeenCalledWith({ note: 'pressed a-0' })
    await expect(chat.pressed({ ...press, sender: {} })).rejects.toThrow()
    listener.pressed = async () => {
      throw new Error('no')
    }
    await expect(chat.pressed(press)).rejects.toThrow('no')
    void connection.close()
    await expect(chat.pressed(press)).rejects.toThrow('closed')
  })

  it('keeps the calls of orca.chat out of reach of orca.host.call', async () => {
    let orcaApi!: WorkerApi
    const { handle, hostCalls } = await startWorker((orca) => {
      orcaApi = orca
      orca.chat.register('my-app', { connect: () => undefined })
    }, true)
    await expect(orcaApi.host.call('chat.status', {})).rejects.toThrow('use orca.chat')
    expect(hostCalls).toEqual([])
    await handle.dispose()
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

  // A post cut off by an update may or may not be in the chat, and nobody can tell.
  it('lets a post finish before an update, starts no other, and still takes messages', async () => {
    const posted = Promise.withResolvers<unknown>()
    const send = vi.fn(() => posted.promise)
    let plugin: PluginChat | undefined
    const { connect, handle, events } = await start(({ chat }) => {
      plugin = chat
      return { ...ME, send, close: () => undefined }
    })
    const connection = await connect()
    connection.start()
    const first = connection.send(POST)
    await settle()
    let settled = false
    const holding = handle.chat!.holdPosts().finally(() => (settled = true))
    expect(await connection.send({ ...POST, id: '8d20' })).toEqual({ kind: 'later', afterMs: 0 })
    await plugin!.received(message('m1'))
    expect({ settled, events, posts: send.mock.calls.length }).toEqual({
      settled: false,
      events: ['m1'],
      posts: 1
    })

    posted.resolve({ kind: 'done', id: 'p1' })
    const resume = await holding
    expect(await first).toEqual({ kind: 'done', id: 'p1' })
    // An update that could not be installed must not silence the old version.
    resume()
    expect(await connection.send({ ...POST, id: '8d20' })).toEqual({ kind: 'done', id: 'p1' })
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

  async function signIn(plugin: PluginSignIn, signal = new AbortController().signal) {
    const { handle } = await startWorker(
      (orca) => orca.chat.register('my-app', { connect: () => ME, signIn: plugin }),
      true
    )
    const shown: unknown[] = []
    const asked: string[] = []
    const answers = [{ password: 'hunter-22' }]
    const result = handle.chat!.signIn({
      app: 'my-app',
      name: 'Scout',
      fields: { token: 'xoxo-secret' },
      secrets: ['xoxo-secret', 'xy7', 'wrong/..'],
      signal,
      show: (step) => shown.push(step),
      ask: async (fields) => {
        asked.push(...fields.map(({ title }) => title))
        return answers.pop() ?? new Promise(() => undefined)
      }
    })
    return { handle, shown, asked, result }
  }

  // The window is the only place where a login could be seen by whoever looks on.
  it('keeps what was typed for a sign-in out of every text, and opens only web pages', async () => {
    const seen: unknown[] = []
    const { handle, shown, asked, result } = await signIn(async ({ fields, show, ask }) => {
      show({ text: `Trying ${fields.token}`, link: 'https://chat.example.com/a' })
      // A code or a link cannot be masked, so these are not shown at all.
      await expect(show({ code: fields.token })).rejects.toThrow('secret')
      const link = `https://chat.example.com/${fields.token}`
      await expect(show({ link })).rejects.toThrow('secret')
      for (const shown of [{ link: 'https://chat.example.com/botxy7/in' }, { qr: 'pin:xy78' }]) {
        await expect(show(shown)).rejects.toThrow('secret')
      }
      await expect(show({ code: 'AB-xy7' })).rejects.toThrow('secret')
      show({ code: 'AXY-xy78' })
      const title = `Password for ${fields.token}`
      const { values } = await ask({ fields: [{ key: 'password', title, secret: true }] })
      const { password } = values
      for (const link of ['file:///etc/hosts', 'my-app://open']) {
        expect(() => show({ link })).toThrow()
      }
      seen.push(password)
      throw new Error(`no access with ${password} and ${fields.token}`)
    })
    expect(handle.chat!.signIns).toEqual(['my-app'])
    await expect(result).rejects.toThrow('no access with [hidden] and [hidden]')
    expect(seen).toEqual(['hunter-22'])
    expect(asked).toEqual(['Password for [hidden]'])
    expect(shown).toEqual([
      { text: 'Trying [hidden]', link: 'https://chat.example.com/a' },
      { code: 'AXY-xy78' }
    ])

    const wrong = await signIn(() => ({ login: { token: 7, secret: 'abc-secret' } }))
    await expect(wrong.result).rejects.toThrow(/^signIn\(\) must return a login[^:]*$/)
  })

  it('ends a question and the sign-in with the window, and takes what comes first', async () => {
    const window = new AbortController()
    const ends: string[] = []
    const closed = await signIn(async ({ ask, signal }) => {
      await ask({})
      signal.addEventListener('abort', () => ends.push('signal'))
      await ask({}).catch(() => ends.push('question'))
      return { login: { token: 'late' } }
    }, window.signal)
    closed.result.catch(() => undefined)
    await settle()
    window.abort()
    await expect(closed.result).rejects.toMatchObject({ code: 'cancelled' })
    await settle()
    expect(ends.toSorted()).toEqual(['question', 'signal'])

    let open: Promise<unknown> | undefined
    const scanned = await signIn(async ({ ask }) => {
      await ask({})
      open = ask({}).catch(() => 'ended')
      return { login: { token: 'scanned' }, owner: { id: 'maya', mail: 'x' } }
    })
    expect(await scanned.result).toEqual({ login: { token: 'scanned' }, owner: { id: 'maya' } })
    expect(await open).toBe('ended')
  })
})
