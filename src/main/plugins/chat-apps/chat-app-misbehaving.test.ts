import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as HostProtocol from '#shared/plugins/workers/plugin-host-protocol'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { makeFakeJournal } from '../../lark/__tests__/fake-reply-journal'
import type { PluginService } from '../plugin-service'
import type { ChatAppConnectionKeeper } from './chat-app-connection-keeper'
import type { ChatAppOwnerNotice } from './chat-app-answer-rows'
import { noPresses } from './chat-app-accounts.test-fixture'
import { PLUGIN_CHAT_APPS_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'

// Real processes start here in skipped time, which on a busy computer would run out first.
vi.mock('#shared/plugins/workers/plugin-host-protocol', async (real) => ({
  ...(await real<typeof HostProtocol>()),
  PLUGIN_WORKER_READY_TIMEOUT_MS: 24 * 60 * 60_000
}))

const KEY = 'samples.my-app'
const ID = `${KEY}/my-app/chat.example.com/scout`
const PLUGIN = readFileSync(join(__dirname, '__fixtures__/misbehaving-chat-app/main.mjs'), 'utf8')
/** Three posts, as the pretend app takes 12 characters. */
const LONG = 'first part.\n\nsecond one.\n\nthird post.'
const PARTS = ['first part.', 'second one.', 'third post.']
const MINUTE = 60_000

let entries: string
beforeAll(async () => {
  entries = mkdtempSync(join(tmpdir(), 'orca-plugin-host-'))
  await build({
    entryPoints: [resolve('src/main/plugins/workers/plugin-host-entry.ts')],
    outdir: entries,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'silent'
  })
})
afterAll(() => rmSync(entries, { recursive: true, force: true }))

/** Orca with the pretend app: its real process, the real connection, and answers that wait. */
class World {
  readonly folder = mkdtempSync(join(tmpdir(), 'orca-misbehaving-'))
  readonly log = join(this.folder, 'chat-app.log')
  readonly told: ChatAppOwnerNotice[] = []
  readonly messages: string[] = []
  /** Runs before a message counts as taken. */
  onMessage: () => Promise<void> | void = () => undefined
  /** What every open page is told to read again. */
  redraws = 0
  service!: PluginService
  keeper!: ChatAppConnectionKeeper
  private readonly waiting = makeFakeJournal()
  private readonly consents: Record<string, string> = {}
  private readonly disabled: string[] = []
  private outboxClose = (): void => undefined

  async start(): Promise<void> {
    writeFileSync(this.log, '')
    const { setSecretStore } = await import('#shared/secure-storage/secret-store')
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(text),
      decryptString: (sealed) => sealed.toString()
    })
    const { PluginService: Service } = await import('../plugin-service')
    const { installPluginResidentWorkerWarmer } =
      await import('../workers/worker-admission/plugin-resident-worker')
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    const { ChatAppConnectionKeeper: Keeper } = await import('./chat-app-connection-keeper')
    const { ChatAppAccountStore } = await import('./chat-app-account-store')
    const { ChatAppStateStore } = await import('./chat-app-state-store')
    const { ChatAppOutbox } = await import('./chat-app-outbox')
    await this.install('1.0.0')
    this.service = new Service({
      userDataPath: this.folder,
      hostVersion: '1.5.0',
      hostEntryPath: join(entries, 'plugin-host-entry.js'),
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => this.disabled,
      getPluginConsents: () => this.consents,
      getDevPluginPaths: () => []
    })
    installPluginResidentWorkerWarmer(this.service)
    bindChatAppPlugins(this.service)
    const state = new ChatAppStateStore(join(this.folder, 'state.json'))
    const outbox = new ChatAppOutbox({
      state,
      bot: () => undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sending reads and deletes rows only.
      journal: async () => this.waiting.journal as never,
      tellOwner: (notice) => this.told.push(notice),
      drained: async () => undefined
    })
    this.outboxClose = () => {
      outbox.close()
      state.close()
    }
    const { BotChangeNotices } = await import('../../bots/core/bot-change-notices')
    const notices = new BotChangeNotices({ hasBots: () => true, emit: () => (this.redraws += 1) })
    this.keeper = new Keeper({
      store: new ChatAppAccountStore(join(this.folder, 'accounts.enc')),
      botExists: () => true,
      botBeingDeleted: () => false,
      bot: () => undefined,
      listAccounts: async () => undefined,
      inbox: {
        connected: () => undefined,
        seen: async () => undefined,
        received: async (_account, { id }: ChatIncoming) => {
          await this.onMessage()
          this.messages.push(id)
        },
        moved: async () => true,
        grew: async () => undefined,
        people: async () => [],
        forget: async () => undefined,
        leave: async () => undefined,
        close: () => undefined
      },
      outbox,
      presses: noPresses,
      clearPluginData: () => undefined,
      onStateChanged: () => notices.changed({ kinds: ['settings'] })
    })
    await this.service.initialize()
    await this.keeper.start()
    await this.running()
  }

  /** Another version of the pretend app, approved as the owner does it. */
  async install(version: string, source = PLUGIN): Promise<void> {
    const fields = ['does', 'log'].map((key) => ({ key, title: key }))
    const { installTestPlugin } = await import('../plugin-service.test-fixture')
    const installed = await installTestPlugin(
      this.folder,
      {
        id: 'my-app',
        version,
        main: 'main.mjs',
        engines: { orca: `>=${PLUGIN_CHAT_APPS_SINCE}` },
        contributes: { chatApps: [{ id: 'my-app', name: 'My App', chatApi: 'trial-2', fields }] }
      },
      { 'main.mjs': source }
    )
    this.consents[KEY] = installed.consentFingerprint
  }

  async update(version: string, source?: string): Promise<void> {
    await this.install(version, source)
    await this.service.replaceVersion(KEY, () => this.service.refresh())
  }

  async turnOff(): Promise<void> {
    this.disabled.push(KEY)
    await this.service.reconcileActivationState()
  }

  running = () => until(() => expect(this.service.runningWorker(KEY)?.chat).toBeDefined())

  connect(does: string) {
    const login = { does, log: this.log }
    return this.keeper.connect({ pluginKey: KEY, app: 'my-app', botId: 'bot-1', login })
  }

  /** An answer of the assistant that is ready to go. */
  owe(prose: string): void {
    const n = this.waiting.rows.length
    this.waiting.rows.push({
      account: `plugin:${ID}`,
      deliveryId: `dm/m${n}`,
      conversation: { source: 'plugin', externalId: `${ID}:dm:direct` },
      sessionId: 'chat-1',
      epoch: 'epoch',
      messageId: `m${n}`,
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: `dm/m${n}`,
        prose,
        filledAt: Date.now()
      }
    })
    this.keeper.repliesFilled()
  }

  get left(): number {
    return this.waiting.rows.length
  }

  get state() {
    return this.keeper.list()[0]?.state
  }

  /** What reached the chat app, in order. */
  seen(word: string): string[] {
    const lines = readFileSync(this.log, 'utf8')
      .split('\n')
      .map((line) => line.split(/ (.*)/s))
    return lines.filter(([, what]) => what?.startsWith(word)).map(([, what]) => what!)
  }

  savedLogins(): string {
    try {
      return readFileSync(join(this.folder, 'accounts.enc'), 'utf8')
    } catch (error) {
      // Orca deletes the file on another thread, so asking first whether it exists can be too early.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return ''
      }
      throw error
    }
  }

  get posts(): string[] {
    return this.seen('post').map((line) => line.slice('post '.length))
  }

  /** In one process; `beside` in the log tells of two that ran at the same time. */
  mostOpen(): number {
    let most = 0
    const open = new Map<string, number>()
    for (const line of readFileSync(this.log, 'utf8').split('\n')) {
      const [pid = '', what = ''] = line.split(' ')
      if (what === 'open') {
        for (const other of open.keys()) {
          if (other !== pid) {
            open.delete(other)
          }
        }
        open.set(pid, (open.get(pid) ?? 0) + 1)
      } else if (what === 'closed') {
        open.set(pid, (open.get(pid) ?? 1) - 1)
      }
      most = Math.max(most, ...open.values())
    }
    return most
  }

  async end(): Promise<void> {
    this.keeper.stop()
    this.outboxClose()
    const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
    bindChatAppPlugins(null)
    const ended = this.service.dispose()
    await passUntil(ended)
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** Real time goes on in the other process; only the pauses of Orca are skipped. */
const until = (check: () => void) =>
  expect.poll(async () => (check(), true), { timeout: 20_000 }).toBe(true)
const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms)
async function passUntil(done: Promise<unknown>): Promise<void> {
  let isDone = false
  void done.finally(() => (isDone = true))
  while (!isDone) {
    await passed(500)
    await new Promise((next) => setImmediate(next))
  }
}
/** Skips pauses until it is so; not too fast, as the other process answers in real time. */
async function eventually(check: () => void, step = 1_000): Promise<void> {
  await expect
    .poll(async () => (await passed(step), check(), true), { timeout: 20_000, interval: 100 })
    .toBe(true)
}

type Row = { does: string; orca: string; trick: string; see: (world: World) => Promise<void> }
const posts = (world: World, expected: string[]) => () => expect(world.posts).toEqual(expected)
const codes = (world: World) => world.told.map(({ code }) => code)

/** Everything the pretend app does wrong, and what Orca does then. */
const TABLE: Row[] = [
  {
    does: 'answers a post with a word nobody knows',
    orca: 'counts it as unknown: no repeat, the rest goes, the owner is told',
    trick: 'unknown result',
    see: async (world) => {
      world.owe(LONG)
      await until(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(PARTS)
      expect(codes(world)).toEqual(['answerUnsure', 'answerUnsure', 'answerUnsure'])
    }
  },
  {
    does: 'answers a post with nothing, a bare word, a function',
    orca: 'the same, and never takes it for a success',
    trick: 'result without sense',
    see: async (world) => {
      world.owe(LONG)
      await until(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(PARTS)
      expect(codes(world)).toEqual(['answerUnsure', 'answerUnsure', 'answerUnsure'])
    }
  },
  {
    does: 'says "later, at once" without end',
    orca: 'tries once a second at most',
    trick: 'later at once',
    see: async (world) => {
      world.owe('short')
      await until(posts(world, ['short']))
      await passed(10_000)
      expect(world.posts.length).toBeLessThanOrEqual(11)
      await eventually(() => expect(world.posts.length).toBeGreaterThan(1))
      expect(world.left).toBe(1)
    }
  },
  {
    does: 'says "later" and means years',
    orca: 'tells the owner at once, and does not keep asking',
    trick: 'later for years',
    see: async (world) => {
      world.owe('short')
      await until(() => expect(codes(world)).toEqual(['answerLate']))
      await passed(MINUTE)
      expect(world.posts).toEqual(['short'])
    }
  },
  {
    does: 'is somebody else after a reconnect',
    orca: 'stays out and sends nothing there',
    trick: 'somebody else',
    see: async (world) => {
      await reconnect()
      await until(() => expect(world.seen('connect')).toHaveLength(2))
      world.owe('short')
      await eventually(() => expect(world.state).toBe('other-bot'))
      await passed(MINUTE)
      expect(world.posts).toEqual([])
    }
  },
  {
    does: 'passes on 12,000 messages at once while Orca is busy',
    orca: 'takes what fits, then reconnects; its process and its answers go on',
    trick: 'messages without end',
    see: async (world) => {
      const { chat } = world.service.runningWorker(KEY)!
      const busy = Promise.withResolvers<void>()
      world.onMessage = () => busy.promise
      await until(() => expect(world.seen('refused')).toHaveLength(1))
      busy.resolve()
      await eventually(() => expect(world.seen('connect')).toHaveLength(2))
      expect(world.messages.length).toBeGreaterThanOrEqual(10_000)
      world.owe('short')
      await eventually(() => expect(world.left).toBe(0))
      expect(codes(world)).toEqual([])
      expect(world.service.runningWorker(KEY)!.chat).toBe(chat)
    }
  },
  {
    does: 'passes on a message of 5 million characters',
    orca: 'refuses it, says so on the page, and takes the next one',
    trick: 'a huge message',
    see: async (world) => {
      await until(() => expect(world.messages).toEqual(['small']))
      expect(world.keeper.list()[0]?.refused).toMatchObject({ why: 'too-long', count: 1 })
    }
  },
  {
    does: 'reports its state 5,000 times',
    orca: 'keeps up, and does not redraw every page each time',
    trick: 'reports without end',
    see: async (world) => {
      await until(() => expect(world.messages).toEqual(['after']))
      expect(world.keeper.list()[0]?.text).toBe('report 4999')
      expect(world.redraws).toBeLessThan(100)
    }
  },
  {
    does: 'writes 5,000 lines into its log',
    orca: 'keeps the last ones',
    trick: 'log without end',
    see: async (world) => {
      const lines = () => world.service.getLogs(KEY).map(({ line }) => line)
      await until(() => expect(lines()).toContain('line 4999'))
      expect(lines()).not.toContain('line 0')
      expect(lines().length).toBeLessThanOrEqual(1_000)
    }
  },
  {
    does: 'never answers a post',
    orca: 'after 30 seconds it counts as unknown, the rest goes',
    trick: 'send hangs',
    see: async (world) => {
      world.owe(LONG)
      await until(posts(world, PARTS.slice(0, 1)))
      await passed(29_000)
      expect(world.posts).toHaveLength(1)
      await eventually(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(PARTS)
      expect(codes(world)).toEqual(['answerUnsure'])
    }
  },
  {
    does: 'never finishes closing',
    orca: 'ends its process after 5 seconds, and only then connects again',
    trick: 'close hangs',
    see: async (world) => {
      const { chat } = world.service.runningWorker(KEY)!
      void reconnect()
      await eventually(() => expect(world.seen('open')).toHaveLength(2))
      expect(world.service.runningWorker(KEY)!.chat).not.toBe(chat)
    }
  },
  {
    does: 'blocks its whole process during a post',
    orca: 'ends the process and starts it again; only that post is unknown',
    trick: 'blocks its process',
    see: async (world) => {
      world.owe(LONG)
      await until(posts(world, PARTS.slice(0, 1)))
      await eventually(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(PARTS)
      expect(codes(world)).toEqual(['answerUnsure'])
    }
  },
  ...['exits during a post', 'throws beside a post'].map((trick): Row => ({
    does: trick === 'exits during a post' ? 'ends during a post' : 'throws where nobody catches',
    orca: 'starts it again; that post is unknown, the rest goes, nothing twice',
    trick,
    see: async (world) => {
      world.owe(LONG)
      await eventually(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(PARTS)
      expect(codes(world)).toEqual(['answerUnsure'])
      expect(world.seen('open')).toHaveLength(2)
    }
  })),
  {
    does: 'passes on messages that are none',
    orca: 'refuses each, counts them on the page, and takes the good one',
    trick: 'broken messages',
    see: async (world) => {
      await until(() => expect(world.messages).toEqual(['circle', 'good']))
      expect(world.keeper.list()[0]).toMatchObject({ state: 'connected', refused: { count: 6 } })
    }
  },
  {
    does: 'forges calls of a connection it does not have',
    orca: 'takes nothing from them',
    trick: 'forged frames',
    see: async (world) => {
      await until(() => expect(world.messages).toEqual(['good']))
      expect(world.state).toBe('connected')
    }
  },
  {
    does: 'opens a connection that Orca gave up long ago',
    orca: 'closes it, and only then opens the next one',
    trick: 'connects too late',
    see: async (world) => {
      await reconnect()
      await until(() => expect(world.seen('connect')).toHaveLength(2))
      await reconnect()
      await until(() => expect(world.seen('closed')).toHaveLength(2))
      await eventually(() => expect(world.seen('open')).toHaveLength(3))
    }
  },
  {
    does: 'goes on talking through a closed connection',
    orca: 'takes nothing from it, and it does not end the new one',
    trick: 'talks after the end',
    see: async (world) => {
      await reconnect()
      await eventually(() => expect(world.seen('open')).toHaveLength(2))
      await until(() => expect(world.state).toBe('connected'))
      world.owe('short')
      await until(() => expect(world.left).toBe(0))
      expect(world.seen('talked')).toHaveLength(1)
      expect(codes(world)).toEqual([])
      expect(world.messages).toEqual([])
      expect(world.state).toBe('connected')
    }
  },
  {
    does: 'takes long for a post while it is updated',
    orca: 'waits for that post, then the new version sends the rest',
    trick: 'slow post',
    see: async (world) => {
      world.owe(LONG)
      await until(posts(world, PARTS.slice(0, 2)))
      await world.update('2.0.0')
      await eventually(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(PARTS)
      expect(codes(world)).toEqual([])
      expect(world.seen('open')).toHaveLength(2)
    }
  },
  {
    does: 'does not start any more after an update',
    orca: 'says so, keeps the answer, and sends it with the next version',
    trick: 'nothing wrong',
    see: async (world) => {
      await world.update('2.0.0', 'export default () => { throw new Error("no") }')
      await eventually(() => expect(world.state).toBe('plugin-stopped'))
      world.owe('short')
      await passed(10 * MINUTE)
      expect(world.left).toBe(1)
      await world.update('3.0.0')
      await eventually(() => expect(world.left).toBe(0))
      expect(world.posts).toEqual(['short'])
    }
  }
]

/** As after a sleep: the connection is replaced. */
async function reconnect(): Promise<void> {
  const { publishSystemResume } = await import('../../power/system-power-lifecycle')
  publishSystemResume()
}

describe('a chat app that misbehaves on purpose', () => {
  let world: World
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    vi.resetModules()
    vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'main')
    world = new World()
    await world.start()
  })
  afterEach(async () => {
    await world.end()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each(TABLE)('$does: Orca $orca', async ({ trick, see }) => {
    expect(await world.connect(trick)).toMatchObject({ ok: true })
    await see(world)
    expect(world.mostOpen()).toBeLessThanOrEqual(1)
    expect(world.seen('beside')).toEqual([])
    await passUntil(world.turnOff())
    expect(world.service.runningWorker(KEY)).toBeNull()
  })

  it.each([
    ['hangs while connecting', 'connect hangs', { reason: 'failed' }],
    ['connects to nothing', 'connects to nothing', { reason: 'failed' }],
    ['has limits without sense', 'limits without sense', { reason: 'failed' }]
  ])('%s: Orca saves no login and says so', async (_does, trick, refusal) => {
    const result = world.connect(trick)
    await passUntil(result)
    expect(await result).toMatchObject({ ok: false, ...refusal })
    await eventually(() => expect(world.keeper.list()).toEqual([]))
    expect(world.savedLogins()).not.toContain(trick)
    await world.running()
    expect(await world.connect('nothing wrong')).toMatchObject({ ok: true })
    expect(world.mostOpen()).toBe(1)
  })
})
