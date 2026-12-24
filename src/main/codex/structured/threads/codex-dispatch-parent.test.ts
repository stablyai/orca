import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CodexSharedServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'
import {
  fakeCodex,
  launch as sharedLaunch
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'
import { codexSharedServerSpec } from '../../app-server/shared-servers/codex-shared-server-key'
import { withOrcaChatOriginator } from '../launch/codex-dispatch-launch'
import { openCodexThread } from './codex-structured-thread-open'

async function dispatchFixture(during?: (method: string) => void | Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'orca-dispatch-'))
  onTestFinished(() => rm(home, { force: true, recursive: true }))
  const directory = join(home, '.orca-dispatch')
  const parents = new Map<string, Record<string, unknown>>()
  const subscriptions = new Set<string>()
  const children: string[] = []
  let serial = 0
  const connection = {
    async request(method: string, args: Record<string, unknown> = {}) {
      const id = String(args.threadId)
      await during?.(method)
      switch (method) {
        case 'thread/start': {
          const thread = {
            id: String(++serial),
            originator: 'orca_desktop',
            historyMode: args.historyMode,
            threadSource: args.threadSource,
            preview: '',
            path: join(home, 'sessions', 'file')
          }
          parents.set(thread.id, thread)
          subscriptions.add(thread.id)
          return { thread }
        }
        case 'thread/read':
          return { thread: parents.get(id) }
        case 'thread/turns/list':
          return { data: [] }
        case 'thread/unsubscribe':
          return { status: subscriptions.delete(id) ? 'unsubscribed' : 'notLoaded' }
        case 'thread/inject_items':
          return {}
        case 'thread/fork':
          children.push(id)
          return {
            thread: { id: String(++serial), attachedToThreadId: args.attachToSource ? id : null }
          }
        default:
          throw new Error(method)
      }
    }
  }
  const launch = { cwd: home, codexHome: home, resumeThreadId: null }
  return { connection, launch, parents, subscriptions, children, directory }
}

it('keeps simultaneous dispatches attached to one clean parent and never copies a later conversation', async () => {
  const { connection, launch, parents } = await dispatchFixture()
  const open = (handle: string) =>
    openCodexThread(
      connection,
      {
        ...launch,
        commandEnv: { ORCA_TERMINAL_HANDLE: handle }
      },
      1000
    )
  const [first, second] = await Promise.all([open('structworker_a'), open('structworker_b')])
  const parent = first.thread?.attachedToThreadId
  expect(typeof parent).toBe('string')
  expect(second.thread?.attachedToThreadId).toBe(parent)
  expect(second.threadId).not.toBe(first.threadId)
  expect((await open('term_a')).thread?.attachedToThreadId).toBeUndefined()
  const bot = await openCodexThread(connection, { ...launch, botChat: true }, 1000)
  expect(bot.thread?.attachedToThreadId).toBe(parent)
  expect(bot.threadId).not.toBe(first.threadId)
  const original = parents.get(String(parent))!
  original.preview = 'An unrelated user message'
  const next = await open('structworker_c')
  expect(next.thread?.attachedToThreadId).toBeTypeOf('string')
  expect(next.thread?.attachedToThreadId).not.toBe(parent)
})

it('isolates parents by effective home and ignores legacy markers and lock paths', async () => {
  const { connection, launch, directory } = await dispatchFixture()
  await writeFile(directory, 'untouched')
  const bot = { ...launch, botChat: true, env: { CODEX_HOME: join(launch.cwd, 'shell') } }
  const first = await openCodexThread(connection, { ...bot, codexHome: null }, 1000)
  const second = await openCodexThread(connection, bot, 1000)
  const again = await openCodexThread(connection, { ...bot, codexHome: null }, 1000)
  expect(first.thread?.attachedToThreadId).not.toBe(second.thread?.attachedToThreadId)
  expect(again.thread?.attachedToThreadId).toBe(first.thread?.attachedToThreadId)
  expect(await readFile(directory, 'utf8')).toBe('untouched')
})

it('uses the Windows child spelling for attached launches and respects deleted homes', () => {
  const bot = {
    cwd: '/repo',
    command: 'codex',
    args: ['app-server'],
    codexHome: null,
    resumeThreadId: null,
    botChat: true as const,
    env: { Codex_Home: 'custom' }
  }
  expect(withOrcaChatOriginator(bot, 'win32').env).toEqual({ CODEX_HOME: 'custom' })
  const duplicate = { ...bot, env: { ...bot.env, CODEX_HOME: 'explicit' } }
  expect(withOrcaChatOriginator(duplicate, 'win32').env).toEqual({ CODEX_HOME: 'explicit' })
  const removed = withOrcaChatOriginator({ ...bot, envToDelete: ['codex_home'] }, 'win32')
  expect(removed.env).toEqual({})
  expect(removed.envToDelete).toContain('CODEX_HOME')
  expect(withOrcaChatOriginator(bot, 'linux').env).toEqual({ Codex_Home: 'custom' })
  const manual = { ...bot, botChat: undefined }
  expect(withOrcaChatOriginator(manual, 'win32')).toBe(manual)
})

it('anchors relative homes to the actual pooled or dedicated server directory', async () => {
  const { connection, launch } = await dispatchFixture()
  vi.stubEnv('HOME', launch.cwd)
  vi.stubEnv('USERPROFILE', launch.cwd)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const bot = {
    ...launch,
    botChat: true,
    codexHome: null,
    env: { CODEX_HOME: 'relative' },
    command: 'codex',
    cwd: join(launch.cwd, 'repo')
  }
  const pooled = async (args: string[]) => {
    const spec = await codexSharedServerSpec({ ...bot, args: [...args, 'app-server'] }, [])
    const opened = await openCodexThread(
      { ...connection, sharedServerCwd: spec.launch.cwd },
      bot,
      1000
    )
    return opened.thread?.attachedToThreadId
  }
  const shared = await pooled([])
  const configured = await pooled(['-c', 'web_search="disabled"'])
  const dedicated = await openCodexThread(connection, bot, 1000)
  const byAbsoluteHome = await openCodexThread(
    connection,
    { ...bot, codexHome: join(launch.cwd, 'relative') },
    1000
  )
  expect(byAbsoluteHome.thread?.attachedToThreadId).toBe(shared)
  expect(dedicated.thread?.attachedToThreadId).toBe(configured)
  expect(shared).not.toBe(configured)
})

it('cancels a queued start without opening a thread or blocking another home', async () => {
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const { launch, connection, parents, children } = await dispatchFixture(async (method) => {
    if (method === 'thread/fork' && parents.size === 1) {
      entered.resolve()
      await gate.promise
    }
  })
  const bot = { ...launch, botChat: true }
  const first = openCodexThread(connection, bot, 1000)
  await entered.promise
  try {
    const ctl = new AbortController()
    const pending = openCodexThread(connection, bot, 1000, ctl.signal)
    ctl.abort(new Error('queued cancellation'))
    await expect(pending).rejects.toThrow('queued cancellation')
    const other = await openCodexThread(
      connection,
      { ...bot, codexHome: join(launch.cwd, 'other') },
      1000
    )
    expect(other.thread?.attachedToThreadId).toBeTypeOf('string')
  } finally {
    gate.resolve()
  }
  const active = await first
  const last = await openCodexThread(connection, bot, 1000)
  expect(last.thread?.attachedToThreadId).toBe(active.thread?.attachedToThreadId)
  expect(children).toHaveLength(3)
})

it('expires a queued start without sending late requests or evicting the idle source', async () => {
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const { launch, connection, children } = await dispatchFixture(async (method) => {
    if (method === 'thread/fork') {
      entered.resolve()
      await gate.promise
    }
  })
  const bot = { ...launch, botChat: true }
  const first = openCodexThread(connection, bot, 1000)
  await entered.promise
  vi.useFakeTimers()
  try {
    const expired = openCodexThread(connection, bot, 50)
    const check = expect(expired).rejects.toMatchObject({ name: 'CodexAppServerTimeoutError' })
    await vi.advanceTimersByTimeAsync(50)
    await check
  } finally {
    vi.useRealTimers()
    gate.resolve()
  }
  const active = await first
  const last = await openCodexThread(connection, bot, 1000)
  expect(children).toEqual([active.thread?.attachedToThreadId, last.thread?.attachedToThreadId])
  expect(last.thread?.attachedToThreadId).toBe(active.thread?.attachedToThreadId)
})

it('never replaces a setup error with a second error during source cleanup', async () => {
  const { launch, connection, children } = await dispatchFixture((method) => {
    if (method === 'thread/inject_items' || method === 'thread/unsubscribe') {
      throw new Error(method)
    }
  })
  await expect(openCodexThread(connection, { ...launch, botChat: true }, 1000)).rejects.toThrow(
    'thread/inject_items'
  )
  expect(children).toEqual([])
})

it.each([false, true])(
  'releases only confirmed source subscriptions on a shared server (failed unsubscribe: %s)',
  async (failOnce) => {
    const { launch, connection, subscriptions } = await dispatchFixture()
    const { connect } = fakeCodex()
    const cleanup: string[] = []
    let selfFork = false
    const pool = new CodexSharedServerPool(
      async (spec, handlers) => {
        const server = await connect(spec, handlers)
        return {
          ...server,
          async request(method, args, options) {
            if (selfFork && method === 'thread/fork') {
              const result = { thread: { id: args?.threadId, attachedToThreadId: args?.threadId } }
              options?.onReply?.(result)
              return result
            }
            if (method === 'thread/unsubscribe') {
              cleanup.push(String(args?.threadId))
              if (failOnce && cleanup.length === 1) {
                throw new Error('unsubscribe timed out')
              }
            }
            if (
              [
                'thread/start',
                'thread/read',
                'thread/turns/list',
                'thread/inject_items',
                'thread/unsubscribe',
                'thread/fork'
              ].includes(method)
            ) {
              const result = await connection.request(method, args)
              options?.onReply?.(result)
              return result
            }
            return server.request(method, args, options)
          }
        }
      },
      async () => true,
      () => undefined
    )
    const spec = sharedLaunch(launch.cwd)
    const lease = (sessionId: string) =>
      pool.open(spec, {}, { sessionId, skillRoots: [], codexVersion: 'codex-cli 0.178.0' })
    const creator = await lease('creator')
    const peer = await lease('peer')
    expect(creator.pid).toBe(peer.pid)
    const bot = { ...launch, botChat: true }
    const first = await openCodexThread(creator, bot, 1000)
    const second = await openCodexThread(peer, bot, 1000)
    const parent = String(first.thread?.attachedToThreadId)
    expect(subscriptions.has(parent)).toBe(failOnce)
    expect(second.thread?.attachedToThreadId === parent).toBe(!failOnce)
    await creator.close()
    expect(creator.closeResult?.tree).toBe('exited')
    expect(subscriptions.size).toBe(0)
    expect(cleanup.filter((id) => id === parent)).toHaveLength(failOnce ? 2 : 1)
    expect(cleanup).toContain(first.threadId)
    expect(cleanup).not.toContain(second.threadId)
    expect(peer.closed).toBe(false)
    // A bogus reply must not add the retired source back to the borrowing chat.
    selfFork = true
    await expect(openCodexThread(peer, bot, 1000)).rejects.toThrow('did not attach')
    peer.markOutdated?.()
    await peer.close()
    expect(cleanup).toContain(second.threadId)
    expect(cleanup.filter((id) => id === second.thread?.attachedToThreadId)).toHaveLength(1)
  }
)

it('never reuses a source after an uncertain fork, including a late reply', async () => {
  const { launch, connection, children } = await dispatchFixture()
  const bot = { ...launch, botChat: true }
  const first = await openCodexThread(connection, bot, 1000)
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  const slow = {
    request: async (method: string, args?: Record<string, unknown>) => {
      if (method === 'thread/fork') {
        entered.resolve()
        await gate.promise
      }
      const reply = await connection.request(method, args)
      if (method === 'thread/fork') {
        settled.resolve()
      }
      return reply
    }
  }
  const ctl = new AbortController()
  const pending = openCodexThread(slow, bot, null, ctl.signal)
  await entered.promise
  ctl.abort(new Error('cancelled fork'))
  await expect(pending).rejects.toThrow('cancelled fork')
  const successor = await openCodexThread(connection, bot, 1000)
  expect(successor.thread?.attachedToThreadId).not.toBe(first.thread?.attachedToThreadId)
  gate.resolve()
  await settled.promise
  const next = await openCodexThread(connection, bot, 1000)
  expect(next.thread?.attachedToThreadId).toBe(successor.thread?.attachedToThreadId)
  expect(children).toEqual([
    first.thread?.attachedToThreadId,
    successor.thread?.attachedToThreadId,
    first.thread?.attachedToThreadId,
    successor.thread?.attachedToThreadId
  ])
})

it('cleans up a cancelled start when the parent arrives late and never forks it', async () => {
  const controller = new AbortController()
  const released = Promise.withResolvers<void>()
  const { connection, launch, subscriptions, children } = await dispatchFixture((method) => {
    if (method === 'thread/start') {
      controller.abort(new Error('cancelled start'))
    }
  })
  const host = {
    async request(method: string, args?: Record<string, unknown>) {
      const result = await connection.request(method, args)
      if (method === 'thread/unsubscribe') {
        released.resolve()
      }
      return result
    }
  }
  await expect(
    openCodexThread(host, { ...launch, botChat: true }, null, controller.signal)
  ).rejects.toThrow('cancelled start')
  await released.promise
  expect(subscriptions.size).toBe(0)
  expect(children).toEqual([])
})

it.each([
  { id: '1', attachedToThreadId: '1' },
  { id: 'child', attachedToThreadId: 'other' },
  { id: '', attachedToThreadId: '1' }
])('discards the parent after a malformed fork reply %o', async (thread) => {
  const { connection, launch, parents } = await dispatchFixture()
  const bot = { ...launch, botChat: true }
  const malformed = {
    async request(method: string, args?: Record<string, unknown>) {
      return method === 'thread/fork' ? { thread } : connection.request(method, args)
    }
  }
  await expect(openCodexThread(malformed, bot, 1000)).rejects.toThrow('did not attach')
  const next = await openCodexThread(connection, bot, 1000)
  expect(parents.size).toBe(2)
  expect(next.thread?.attachedToThreadId).toBe('2')
})

it.each(['thread/start', 'thread/fork'])(
  'does not fall back to a visible chat when %s fails',
  async (boundary) => {
    let fail = true
    const { launch, connection, parents, children } = await dispatchFixture((method) => {
      if (fail && method === boundary) {
        fail = false
        throw new Error('request failed')
      }
    })
    const bot = { ...launch, botChat: true }
    await expect(openCodexThread(connection, bot, 1000)).rejects.toThrow('request failed')
    expect(children).toEqual([])
    const before = parents.size
    const retry = await openCodexThread(connection, bot, 1000)
    expect(parents.size).toBe(before + 1)
    expect(retry.thread?.attachedToThreadId).toBeTypeOf('string')
  }
)

it('drops an outer Codex originator only for persistent bot chats and dispatches', () => {
  const launch = {
    cwd: '/workspace',
    command: 'codex',
    args: ['app-server'],
    codexHome: null,
    resumeThreadId: null,
    env: { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop', LANG: 'C' },
    envToDelete: ['TEMP_UNUSED'],
    commandEnv: { ORCA_TERMINAL_HANDLE: 'structworker_a' }
  }
  const worker = withOrcaChatOriginator(launch)
  expect(worker.env).toEqual({ LANG: 'C' })
  expect(worker.envToDelete).toEqual(['TEMP_UNUSED', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE'])
  expect(launch.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE).toBe('Codex Desktop')
  const manual = { ...launch, commandEnv: { ORCA_TERMINAL_HANDLE: 'term_a' } }
  const ephemeral = { ...launch, ephemeral: true as const }
  expect(withOrcaChatOriginator(manual)).toBe(manual)
  expect(withOrcaChatOriginator(ephemeral)).toBe(ephemeral)
  expect(withOrcaChatOriginator({ ...manual, botChat: true }).env).toEqual({ LANG: 'C' })
  const look = { ...manual, ephemeral: true as const, botChat: true as const }
  expect(withOrcaChatOriginator(look)).toBe(look)

  const lowercaseWin = {
    ...launch,
    env: { codex_internal_originator_override: 'Codex Desktop', LANG: 'C' }
  }
  expect(withOrcaChatOriginator(lowercaseWin, 'win32').env).toEqual({ LANG: 'C' })
  expect(withOrcaChatOriginator(lowercaseWin, 'linux').env).toEqual({
    codex_internal_originator_override: 'Codex Desktop',
    LANG: 'C'
  })
  const nonTargetedWin = { ...lowercaseWin, commandEnv: { ORCA_TERMINAL_HANDLE: 'term_a' } }
  expect(withOrcaChatOriginator(nonTargetedWin, 'win32')).toBe(nonTargetedWin)
})
