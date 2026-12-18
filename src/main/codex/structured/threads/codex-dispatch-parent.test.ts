import { randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { withManagedHookInstallLock } from '../../../agent-hooks/installation/locking/managed-hook-install-lock'
import { ownerFileName } from '../../../agent-hooks/installation/locking/managed-hook-lock-records'
import {
  readManagedHookHostIdentity,
  readManagedHookProcessIdentity
} from '../../../agent-hooks/installation/locking/managed-hook-owner-identity'
import { codexSharedServerSpec } from '../../app-server/shared-servers/codex-shared-server-key'
import { processStartIdentity } from '../../../node-runtime/managed-runtime-release-users'
import { withOrcaChatOriginator } from '../launch/codex-dispatch-launch'
import { openCodexThread } from './codex-structured-thread-open'

vi.mock('../../../node-runtime/managed-runtime-release-users', () => ({
  processStartIdentity: vi.fn(async () => 'clock-tick:200')
}))

async function dispatchFixture(during?: (method: string) => void | Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'orca-dispatch-'))
  onTestFinished(() => rm(home, { force: true, recursive: true }))
  const directory = join(home, '.orca-dispatch')
  const lock = join(directory, '.orca', 'managed-hook-install.lock')
  const marker = join(directory, 'parent')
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
          subscriptions.delete(id)
          return {}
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
  return { connection, launch, parents, subscriptions, children, marker, lock, directory }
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

it('uses the server environment for the marker unless an explicit account home wins', async () => {
  const { connection, launch, marker } = await dispatchFixture()
  const shellHome = join(launch.cwd, 'shell')
  vi.stubEnv('HOME', launch.cwd)
  vi.stubEnv('USERPROFILE', launch.cwd)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const bot = { ...launch, botChat: true, env: { CODEX_HOME: shellHome } }
  const first = await openCodexThread(connection, { ...bot, codexHome: null }, 1000)
  const second = await openCodexThread(connection, bot, 1000)
  expect(await readFile(join(shellHome, '.orca-dispatch', 'parent'), 'utf8')).toBe(
    first.thread?.attachedToThreadId
  )
  expect(await readFile(marker, 'utf8')).toBe(second.thread?.attachedToThreadId)
  expect(first.thread?.attachedToThreadId).not.toBe(second.thread?.attachedToThreadId)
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
  const readMarker = (cwd: string) =>
    readFile(join(cwd, 'relative', '.orca-dispatch', 'parent'), 'utf8')
  expect(await readMarker(launch.cwd)).toBe(shared)
  expect(await readMarker(bot.cwd)).toBe(configured)
  expect(dedicated.thread?.attachedToThreadId).toBe(configured)
  expect(shared).not.toBe(configured)
})

it('never falls back to a visible thread when private dispatch storage is unavailable', async () => {
  const { directory, connection, launch, parents, children } = await dispatchFixture()
  await writeFile(directory, 'occupied')
  for (const settings of [
    { botChat: true },
    { commandEnv: { ORCA_TERMINAL_HANDLE: 'structworker_a' } }
  ]) {
    await expect(
      openCodexThread(connection, { ...launch, ...settings }, 1000)
    ).rejects.toMatchObject({ code: 'EEXIST' })
  }
  expect(parents.size).toBe(0)
  expect(children).toEqual([])
  expect(await readFile(directory, 'utf8')).toBe('occupied')
})

it('reclaims a reused PID only after confirming a different process start', async () => {
  const { directory, lock, connection, launch, parents } = await dispatchFixture()
  const parent = join(directory, '.orca')
  await mkdir(parent, { recursive: true })
  const local = await readManagedHookProcessIdentity(process.pid)
  // Seed a legacy record from another runtime, without this process's local release proof.
  const owner = {
    token: randomUUID(),
    pid: process.pid,
    hostIdentity: await readManagedHookHostIdentity(),
    processIdentity: local?.startsWith('linux:')
      ? local.replace(/:\d+$/, ':0')
      : 'previous-process',
    startedAt: 'clock-tick:100'
  }
  const witness = join(parent, ownerFileName(owner.token))
  await writeFile(witness, JSON.stringify(owner))
  await link(witness, lock)
  const bot = { ...launch, botChat: true }
  const readStart = vi.mocked(processStartIdentity)
  if (process.platform === 'linux') {
    for (const pid of [process.pid, 2147483647]) {
      await writeFile(
        lock,
        JSON.stringify({ ...owner, pid, processIdentity: 'linux:pid:[0]:boot:100' })
      )
      await expect(openCodexThread(connection, bot, 0)).rejects.toThrow('Timed out waiting')
      expect(parents.size).toBe(0)
    }
    await writeFile(lock, JSON.stringify(owner))
  }
  for (const observed of [null, 'clock-tick:100']) {
    readStart.mockResolvedValue(observed)
    await expect(openCodexThread(connection, bot, 0)).rejects.toThrow('Timed out waiting')
    expect(parents.size).toBe(0)
  }
  readStart.mockResolvedValue('clock-tick:200')
  await openCodexThread(connection, bot, 1000)
  expect(parents.size).toBe(1)
  await expect(readFile(lock)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('releases a newly subscribed parent even when the start is cancelled before its reply', async () => {
  const controller = new AbortController()
  const reason = new Error('start cancelled')
  const { connection, launch, subscriptions, children, marker } = await dispatchFixture(
    (method) => {
      if (method === 'thread/start') {
        controller.abort(reason)
      }
    }
  )
  const bot = { ...launch, botChat: true }
  await expect(openCodexThread(connection, bot, null, controller.signal)).rejects.toBe(reason)
  expect(subscriptions.size).toBe(0)
  expect(children).toEqual([])
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('leaves an aged live lock intact and never starts a cancelled waiter after release', async () => {
  const { directory, lock, connection, launch, parents } = await dispatchFixture()
  const bot = { ...launch, botChat: true }
  await withManagedHookInstallLock(directory, undefined, async (assertOwned) => {
    // Two launch environments may disagree about the boot ID of a still-live owner.
    const owner = JSON.parse(await readFile(lock, 'utf8'))
    await writeFile(lock, JSON.stringify({ ...owner, processIdentity: 'unknown-boot' }))
    await utimes(lock, new Date(0), new Date(0))
    const signal = AbortSignal.timeout(100)
    // An individual RPC's budget does not bound the wait for another launch.
    await expect(openCodexThread(connection, bot, 1, signal)).rejects.toMatchObject({
      name: 'TimeoutError'
    })
    await assertOwned()
  })
  expect(parents.size).toBe(0)
  await openCodexThread(connection, bot, null)
  expect(parents.size).toBe(1)
})

it.each(['thread/turns/list', 'thread/unsubscribe'])(
  'preserves the new owner and never forks if ownership changes during %s',
  async (boundary) => {
    let successor = ''
    const { connection, launch, lock, marker, subscriptions, children } = await dispatchFixture(
      async (method) => {
        if (method === boundary) {
          const owner = JSON.parse(await readFile(lock, 'utf8'))
          successor = JSON.stringify({ ...owner, token: 'new-owner' })
          await rename(lock, `${lock}.displaced`)
          await writeFile(lock, successor)
          await writeFile(marker, 'successor')
        }
      }
    )
    await expect(openCodexThread(connection, { ...launch, botChat: true }, null)).rejects.toThrow(
      'Lost ownership'
    )
    expect(await readFile(marker, 'utf8')).toBe('successor')
    expect(await readFile(lock, 'utf8')).toBe(successor)
    expect(subscriptions.size).toBe(0)
    expect(children).toEqual([])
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
})
