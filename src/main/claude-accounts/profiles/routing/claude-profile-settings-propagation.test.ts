import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { claudeProfileMarkerPath, describeClaudeProfile } from '../claude-profile-paths'
import type { ClaudeProfileSettingsSessionOutput } from '../setup/claude-profile-settings-session'
import { ClaudeProfileSettingsSession } from '../setup/claude-profile-settings-session'
import {
  inProcessSettingsSessions,
  inProcessSetup
} from '../setup/claude-profile-settings-session.test-support'
import type { ClaudeProfileSettingsSessionHandle } from '../setup/claude-profile-setup-worker'
import { serializeClaudeAccountSettingsWrites } from './claude-account-settings-writes'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'
import { ClaudeProfileSettingsPropagation } from './claude-profile-settings-propagation'
import {
  noteClaudeProfileSettingsAnswered,
  requeueYieldedClaudeProfileSettings,
  type ClaudeProfileSettingsSessionState
} from './claude-profile-settings-session-state'
import {
  ClaudeProfileSettingsPassJoin,
  type ClaudeProfileSettingsResult
} from './claude-profile-settings-waiters'

let root: string

beforeEach(() => {
  // Real path: the watch must match link targets without the temp folder's own link.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'claude-profile-settings-propagation-')))
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const account = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: join(root, 'claude-profiles', id),
  authMethod: 'subscription-oauth',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** Lets every message already in flight between main and the session arrive. */
async function settleMessages(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function setUp(
  options: {
    activeId?: string | null
    ids?: string[]
    sessions?: Pick<ReturnType<typeof inProcessSettingsSessions>, 'open' | 'opened' | 'synced'>
    refreshWaitMs?: number
    setup?: ReturnType<typeof inProcessSetup>
  } = {}
) {
  const ids = options.ids ?? ['a', 'b']
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: ids.map(account),
    activeClaudeManagedAccountId: options.activeId ?? null,
    activeClaudeManagedAccountIdsByRuntime: undefined,
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const userHome = join(root, 'personal')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  const profile = (id: string) =>
    describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  const homes = ids.map((id) => {
    const described = profile(id)
    mkdirSync(described.home, { recursive: true })
    writeFileSync(
      claudeProfileMarkerPath(described),
      JSON.stringify({ version: 1, accountId: id, runtime: 'host' })
    )
    return described.home
  })
  const sessions = options.sessions ?? inProcessSettingsSessions()
  const setup = options.setup ?? inProcessSetup()
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome,
    env: {},
    // Account setup (history, shared files) is a stand-in; settings run the worker's real code.
    runSetup: setup,
    openSettingsSession: sessions.open,
    refreshWaitMs: options.refreshWaitMs ?? 5_000
  })
  const editBase = (value: unknown) =>
    writeFileSync(join(userHome, '.claude', 'settings.json'), JSON.stringify(value))
  const accountSettings = (home: string): unknown =>
    JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))
  return { router, homes, editBase, accountSettings, sessions, settings, profile, setup }
}

it('syncs every account folder while System default is selected', async () => {
  const { router, homes, editBase, accountSettings } = setUp({ activeId: null })
  editBase({ permissions: { deny: ['Artifact'] } })
  await router.settings.syncAll()
  expect(homes.map(accountSettings)).toEqual([
    { permissions: { deny: ['Artifact'] } },
    { permissions: { deny: ['Artifact'] } }
  ])
})

it('carries a save to idle accounts through the watch, without a launch', async () => {
  const { router, homes, editBase, accountSettings } = setUp({ activeId: null })
  editBase({ model: 'one' })
  router.settings.start()
  await expect.poll(() => existsSync(join(homes[1], 'settings.json'))).toBe(true)
  editBase({ model: 'two' })
  await expect
    .poll(() => homes.map(accountSettings), { timeout: 5_000 })
    .toEqual([{ model: 'two' }, { model: 'two' }])
  router.settings.dispose()
})

it('opens no worker when there are no accounts', async () => {
  const { router, sessions } = setUp({ ids: [] })
  await router.settings.syncAll()
  expect(sessions.opened).toBe(0)
})

it('lets a launch finish while a full pass still holds another account', async () => {
  const release = deferred()
  const sessions = inProcessSettingsSessions({
    holdOutput: (message) =>
      message.type === 'account' && message.accountId === 'b' ? release.promise : undefined
  })
  const { router, homes, editBase, accountSettings } = setUp({ activeId: 'a', sessions })
  editBase({ permissions: { deny: ['Artifact'] } })
  const pass = router.settings.syncAll()
  await router.prepareLaunch()
  expect(accountSettings(homes[0])).toEqual({ permissions: { deny: ['Artifact'] } })
  release.resolve()
  await pass
})

it('launches with the restored settings after A, B, A while a pass holds its result', async () => {
  const releaseB = deferred()
  const readGate = deferred()
  let holding = false
  let reads = 0
  const sessions = inProcessSettingsSessions({
    holdOutput: (message) => (holding && message.type === 'account' ? releaseB.promise : undefined),
    beforeRead: async () => {
      // The read after the launch asked waits, so the held result for B arrives first.
      if (++reads === 3) {
        await readGate.promise
      }
    }
  })
  // The gate is the theme-record read, which happens only while Orca's theme is selected.
  const { router, homes, editBase, accountSettings } = setUp({
    ids: ['a'],
    activeId: 'a',
    sessions,
    // Or the launch's own setup step reads, once the pass has ended.
    setup: inProcessSetup({ beforeRead: () => readGate.promise })
  })
  editBase({ theme: 'custom:orca', permissions: { deny: ['A'] } })
  await router.settings.syncAll()
  holding = true
  editBase({ theme: 'custom:orca', permissions: { deny: ['B'] } })
  const pass = router.settings.syncAll()
  await expect.poll(() => accountSettings(homes[0])).toMatchObject({ permissions: { deny: ['B'] } })
  holding = false
  editBase({ theme: 'custom:orca', permissions: { deny: ['A'] } })
  let launched = false
  const launch = router.prepareLaunch().then(() => {
    launched = true
  })
  releaseB.resolve()
  await pass
  await settleMessages()
  // B's result was read before the launch asked, so it cannot answer the launch.
  expect(launched).toBe(false)
  readGate.resolve()
  await launch
  expect(accountSettings(homes[0])).toMatchObject({ permissions: { deny: ['A'] } })
})

it('restores a deleted account copy at launch', async () => {
  const { router, homes, editBase, accountSettings } = setUp({ activeId: 'a' })
  editBase({ permissions: { deny: ['Artifact'] } })
  await router.prepareLaunch()
  rmSync(join(homes[0], 'settings.json'))
  await router.prepareLaunch()
  expect(accountSettings(homes[0])).toEqual({ permissions: { deny: ['Artifact'] } })
})

it('syncs each account at most twice for ten launches per account during a full pass', async () => {
  for (const count of [3, 30]) {
    const ids = Array.from({ length: count }, (_, index) => `acct${count}x${index}`)
    const { router, editBase, profile, sessions } = setUp({ ids })
    editBase({ model: 'x' })
    const pass = router.settings.syncAll()
    const launches = ids.flatMap((id) =>
      Array.from({ length: 10 }, () => router.settings.sync(profile(id)))
    )
    const results = await Promise.all(launches)
    await pass
    expect(results.every((result) => result !== null && result.warnings.length === 0)).toBe(true)
    expect(sessions.synced.length).toBeLessThanOrEqual(2 * count)
  }
})

it('holds a removal until the worker lets go of the account, then forgets it', async () => {
  const gate = deferred()
  let held = false
  const sessions = inProcessSettingsSessions({
    beforeRead: async () => {
      if (!held) {
        held = true
        await gate.promise
      }
    }
  })
  const { router, homes, editBase, profile } = setUp({ ids: ['a'], sessions })
  // The gate is the theme-record read, which happens only while Orca's theme is selected.
  editBase({ theme: 'custom:orca' })
  const pending = router.settings.sync(profile('a'))
  // The worker is about to read and write `a` when removal starts.
  await expect.poll(() => held).toBe(true)
  let stopped = false
  const removal = router.settings.beginRemoval('a').then(() => {
    stopped = true
  })
  await settleMessages()
  expect(stopped).toBe(false)
  gate.resolve()
  await removal
  expect(await pending).toBeNull()
  expect(await router.settings.sync(profile('a'))).toBeNull()
  rmSync(join(homes[0], '..'), { recursive: true })
  router.settings.endRemoval('a')
  // A later account with the same id is synced again: removal left nothing behind.
  setUp({ ids: ['a'], sessions })
  expect(await router.settings.sync(profile('a'))).not.toBeNull()
})

function bareChain(
  openSession: () => Promise<ClaudeProfileSettingsSessionHandle>,
  stallMs = 10
): ClaudeProfileSettingsPropagation {
  return new ClaudeProfileSettingsPropagation({
    ready: Promise.resolve(),
    dataRoot: root,
    userHome: () => join(root, 'personal'),
    userConfigDir: () => undefined,
    accountIds: () => ['a'],
    describe: (id) =>
      describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' }),
    hooksEnabled: () => false,
    claudeVersion: async () => undefined,
    openSession,
    stallMs
  })
}

it('keeps the writer turn until a stalled worker has exited', async () => {
  const exit = deferred()
  let terminated = false
  const listeners: ((message: ClaudeProfileSettingsSessionOutput) => void)[] = []
  const stalled: ClaudeProfileSettingsSessionHandle = {
    // A real worker reports `drained` for the empty queue it starts with, after main has posted.
    post: (message) => {
      if (message.type === 'sync') {
        setImmediate(() => listeners.forEach((listener) => listener({ type: 'drained', seq: 0 })))
      }
    },
    onMessage: (listener) => listeners.push(listener),
    terminate: () => {
      terminated = true
    },
    exited: exit.promise
  }
  const result = bareChain(async () => stalled).syncAll()
  await expect.poll(() => terminated).toBe(true)
  let themeWrote = false
  const theme = serializeClaudeAccountSettingsWrites(async () => {
    themeWrote = true
  })
  await settleMessages()
  expect(themeWrote).toBe(false)
  exit.resolve()
  await Promise.all([theme, result])
  expect(themeWrote).toBe(true)
})

it('answers callers instead of retrying when the worker cannot start', async () => {
  let attempts = 0
  const chain = bareChain(async () => {
    attempts++
    throw new Error('ERR_WORKER_INIT_FAILED')
  })
  const profile = describeClaudeProfile(root, 'a', { executionHostId: 'local', runtime: 'host' })
  expect(await chain.sync(profile)).toBeNull()
  await settleMessages()
  expect(attempts).toBe(1)
})

it('gives a recreated home its settings when only the marker survived', async () => {
  const { router, homes, editBase, accountSettings } = setUp({ ids: ['a'], activeId: 'a' })
  editBase({ permissions: { deny: ['Artifact'] } })
  rmSync(homes[0], { recursive: true })
  await router.prepareLaunch()
  expect(accountSettings(homes[0])).toEqual({ permissions: { deny: ['Artifact'] } })
})

it.skipIf(process.platform === 'win32')(
  'follows a link to a file beside it, and skips saves that change no value',
  async () => {
    const { router, homes, accountSettings, sessions } = setUp({ activeId: null })
    const base = join(root, 'personal', '.claude')
    writeFileSync(join(base, 'real-settings.json'), '{"model":"one"}')
    symlinkSync('real-settings.json', join(base, 'settings.json'))
    router.settings.start()
    await expect.poll(() => existsSync(join(homes[1], 'settings.json'))).toBe(true)
    writeFileSync(join(base, 'real-settings.json'), '{"model":"two"}')
    await expect
      .poll(() => homes.map(accountSettings), { timeout: 5_000 })
      .toEqual([{ model: 'two' }, { model: 'two' }])
    await expect.poll(() => sessions.opened).toBe(2)
    writeFileSync(join(base, 'real-settings.json'), '{"model":"two"}')
    writeFileSync(join(base, 'real-settings.json'), '{"model":"three"}')
    writeFileSync(join(base, 'real-settings.json'), '{"model":"two"}')
    writeFileSync(join(base, 'real-settings.json'), '{\n  "model": "two"\n}\n')
    // ast-grep-ignore: test-no-real-time-wait -- the watch's 300ms settle must pass with no pass to observe
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(sessions.opened).toBe(2)
    router.settings.dispose()
  }
)

it('launches within the refresh bound while its settings step or a pass is stuck', async () => {
  for (const stuck of ['step', 'pass'] as const) {
    const gate = deferred()
    const hold = { beforeRead: () => gate.promise }
    const { router, editBase, setup } = setUp({
      ids: ['a'],
      activeId: 'a',
      refreshWaitMs: 50,
      ...(stuck === 'step' ? { setup: inProcessSetup(hold) } : {}),
      // The pass holds the writer turn while its read of Orca's theme record is stuck.
      ...(stuck === 'pass' ? { sessions: inProcessSettingsSessions(hold) } : {})
    })
    editBase({ theme: 'custom:orca' })
    const pass = stuck === 'pass' ? router.settings.syncAll() : null
    await router.prepareLaunch()
    expect(setup.starts).toBe(1)
    gate.resolve()
    await pass
  }
})

it('runs one worker per launch and no settings session beside it', async () => {
  for (const count of [1, 10]) {
    const { router, editBase, setup, sessions } = setUp({ ids: ['a'], activeId: 'a' })
    editBase({ model: 'x' })
    for (let launch = 0; launch < count; launch++) {
      await router.prepareLaunch()
    }
    expect(setup.starts).toBe(count)
    expect(sessions.opened).toBe(0)
  }
})

it('lets a waiting save through while launches keep coming', async () => {
  const profile = (id: string) =>
    describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  const order: string[] = []
  let seq = 1
  const session: ClaudeProfileSettingsSession = new ClaudeProfileSettingsSession(
    {
      dataRoot: root,
      userHome: join(root, 'personal'),
      userConfigDir: undefined,
      hooks: false,
      claudeVersion: undefined
    },
    {
      readThemeBeforeOrca: async () => undefined,
      post: (message) => {
        if (message.type !== 'account') {
          return
        }
        order.push(message.accountId)
        // Every result brings a new launch, as a busy user would.
        setImmediate(() =>
          session.receive(
            order.length < 20
              ? {
                  type: 'sync',
                  seq: ++seq,
                  profiles: [profile(`l${order.length}`)],
                  priority: true
                }
              : { type: 'close' }
          )
        )
      }
    }
  )
  session.receive({ type: 'sync', seq: 1, profiles: [profile('saved')], priority: false })
  session.receive({ type: 'sync', seq: 1, profiles: [profile('l0')], priority: true })
  await session.run()
  expect(order.indexOf('saved')).toBeGreaterThanOrEqual(0)
  expect(order.indexOf('saved')).toBeLessThan(4)
})

it('syncs an identical save again after a pass that did not finish', async () => {
  const real = inProcessSettingsSessions()
  let failNext = false
  const sessions = {
    ...real,
    open: async (data: Parameters<typeof real.open>[0]) => {
      if (failNext) {
        failNext = false
        throw new Error('ERR_WORKER_INIT_FAILED')
      }
      return real.open(data)
    }
  }
  const { router, homes, editBase, accountSettings } = setUp({ ids: ['a'], sessions })
  editBase({ model: 'one' })
  router.settings.start()
  await expect.poll(() => existsSync(join(homes[0], 'settings.json'))).toBe(true)
  failNext = true
  editBase({ model: 'two' })
  await expect.poll(() => failNext).toBe(false)
  editBase({ model: 'two' })
  await expect.poll(() => accountSettings(homes[0]), { timeout: 5_000 }).toEqual({ model: 'two' })
  router.settings.dispose()
})

it('retries an identical save after an account could not be written', async () => {
  const { router, homes, editBase, accountSettings, sessions } = setUp({ ids: ['a'] })
  editBase({ model: 'one' })
  router.settings.start()
  await expect.poll(() => existsSync(join(homes[0], 'settings.json'))).toBe(true)
  rmSync(join(homes[0], 'settings.json'))
  mkdirSync(join(homes[0], 'settings.json'))
  editBase({ model: 'two' })
  // The second pass has reported the account, so its write failed before the repair.
  await expect.poll(() => sessions.synced.length, { timeout: 5_000 }).toBe(2)
  rmSync(join(homes[0], 'settings.json'), { recursive: true })
  writeFileSync(join(homes[0], 'settings.json'), '{"model":"one"}')
  editBase({ model: 'two' })
  await expect.poll(() => accountSettings(homes[0]), { timeout: 5_000 }).toEqual({ model: 'two' })
  router.settings.dispose()
})

it('keeps one pending join however many saves arrive', () => {
  const { router, editBase } = setUp({ ids: ['a'] })
  editBase({ model: 'x' })
  const first = router.settings.syncAll()
  expect(router.settings.syncAll()).toBe(first)
})

it('waits for an account a second save asked again after it finished the first', async () => {
  const releaseB = deferred()
  let heldB = false
  const sessions = inProcessSettingsSessions({
    holdOutput: (message) => {
      if (message.type !== 'account' || message.accountId !== 'b' || heldB) {
        return undefined
      }
      heldB = true
      return releaseB.promise
    }
  })
  const { router, homes, editBase, sessions: used } = setUp({ sessions })
  editBase({ model: 'one' })
  const first = router.settings.syncAll()
  await expect.poll(() => used.synced).toContain('b')
  // Account a is done with the first save; it cannot take the second one.
  rmSync(join(homes[0], 'settings.json'))
  mkdirSync(join(homes[0], 'settings.json'))
  editBase({ model: 'two' })
  const second = router.settings.syncAll()
  releaseB.resolve()
  expect(await second).toBe(false)
  await first
})

it('gives late launch joiners one shared resync after a first setup settings step', async () => {
  const hold = deferred()
  const setup = inProcessSetup({ afterStep: () => hold.promise })
  const { router, homes, editBase, accountSettings, profile } = setUp({
    ids: ['a'],
    activeId: 'a',
    setup
  })
  rmSync(claudeProfileMarkerPath(profile('a')))
  editBase({ model: 'one' })
  const first = router.prepareLaunch()
  await expect.poll(() => existsSync(join(homes[0], 'settings.json'))).toBe(true)
  editBase({ model: 'two' })
  let resyncs = 0
  const sync = router.settings.sync.bind(router.settings)
  router.settings.sync = (...args) => {
    resyncs++
    return sync(...args)
  }
  const late = Array.from({ length: 10 }, () => router.prepareLaunch())
  // These launches join while setup is still held.
  await settleMessages()
  hold.resolve()
  await Promise.all([first, ...late])
  expect(setup.starts).toBe(1)
  expect(resyncs).toBe(1)
  expect(accountSettings(homes[0])).toEqual({ model: 'two' })
})

it('keeps one pending join across an empty pass that just ended', async () => {
  const join = new ClaudeProfileSettingsPassJoin()
  const a = Promise.withResolvers<ClaudeProfileSettingsResult>()
  const b = Promise.withResolvers<ClaudeProfileSettingsResult>()
  void join.join([])
  const first = join.join([a.promise])
  await Promise.resolve()
  const second = join.join([b.promise])
  a.resolve({ surfaces: {}, warnings: [] })
  b.resolve(null)
  expect(second).toBe(first)
  expect(await first).toBe(false)
})

it('holds only pending requests however many saves join a pass', async () => {
  for (const accounts of [5, 50]) {
    const join = new ClaudeProfileSettingsPassJoin()
    const pending = Array.from({ length: accounts }, () =>
      Promise.withResolvers<ClaudeProfileSettingsResult>()
    )
    const pass = join.join(pending.map((request) => request.promise))
    // Ten saves per account: each finishes one account's request and asks it again.
    for (let save = 0; save < 10 * accounts; save++) {
      const slot = save % accounts
      pending[slot].resolve({ surfaces: {}, warnings: [] })
      await Promise.resolve()
      pending[slot] = Promise.withResolvers<ClaudeProfileSettingsResult>()
      void join.join([pending[slot].promise])
      expect(join.waiting).toBeLessThanOrEqual(accounts)
    }
    pending.forEach((request) => request.resolve({ surfaces: {}, warnings: [] }))
    expect(await pass).toBe(true)
  }
})

function busyPass(ids: string[], sessions: ReturnType<typeof inProcessSettingsSessions>) {
  const describe = (id: string) =>
    describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  for (const id of ids) {
    mkdirSync(describe(id).home, { recursive: true })
    writeFileSync(
      claudeProfileMarkerPath(describe(id)),
      JSON.stringify({ version: 1, accountId: id, runtime: 'host' })
    )
  }
  mkdirSync(join(root, 'personal', '.claude'), { recursive: true })
  writeFileSync(join(root, 'personal', '.claude', 'settings.json'), '{"model":"x"}')
  return {
    describe,
    propagation: new ClaudeProfileSettingsPropagation({
      ready: Promise.resolve(),
      dataRoot: root,
      userHome: () => join(root, 'personal'),
      userConfigDir: () => undefined,
      accountIds: () => ids,
      describe,
      hooksEnabled: () => false,
      claudeVersion: async () => undefined,
      openSession: sessions.open,
      yieldMs: 0
    })
  }
}

it('hands the writer turn to a waiting writer within a bounded number of accounts', async () => {
  for (const count of [20, 200]) {
    let doneBeforeWriter = -1
    let writer: Promise<void> | null = null
    const sessions = inProcessSettingsSessions({
      // Theme restore or a first setup asks for the turn once the pass has synced one account.
      holdOutput: (message) => {
        if (message.type === 'account' && !writer) {
          writer = serializeClaudeAccountSettingsWrites(async () => {
            doneBeforeWriter = sessions.synced.length
          })
        }
        return undefined
      }
    })
    const { propagation } = busyPass(
      Array.from({ length: count }, (_, index) => `busy${count}x${index}`),
      sessions
    )
    expect(await propagation.syncAll()).toBe(true)
    await writer
    // A few accounts in flight when the writer asked, never the rest of the pass.
    expect(doneBeforeWriter).toBeLessThanOrEqual(6)
    // Every account still synced, with no request answered empty.
    expect(new Set(sessions.synced).size).toBe(count)
  }
})

it('drops a first setup turn request whose worker exits while a pass holds the turn', async () => {
  const hold = deferred()
  const sessions = inProcessSettingsSessions({ beforeRead: () => hold.promise })
  const { propagation, describe } = busyPass(['a', 'b'], sessions)
  writeFileSync(join(root, 'personal', '.claude', 'settings.json'), '{"theme":"custom:orca"}')
  const pass = propagation.syncAll()
  await expect.poll(() => sessions.opened).toBe(1)
  const exited = deferred()
  const turn = propagation.setupTurn(describe('c'), true, exited.promise)
  // The setup worker times out and exits while the pass still holds the turn.
  exited.resolve()
  await expect(turn).resolves.toMatchObject({ kind: 'skip' })
  hold.resolve()
  await pass
})

it('drops an answered launch priority before requeuing a later background save', () => {
  const profile = describeClaudeProfile(root, 'a', { executionHostId: 'local', runtime: 'host' })
  const session: ClaudeProfileSettingsSessionState = {
    handle: { post: () => {}, onMessage: () => {}, terminate: () => {}, exited: Promise.resolve() },
    closing: true,
    lastSent: 2,
    drops: new Map(),
    openedAt: 0,
    unanswered: new Map([
      [
        'a',
        {
          profile,
          latestSeq: 2,
          launchSeq: 1
        }
      ]
    ]),
    yielded: true
  }
  // The first answer arrives after a later background save has joined the same account.
  noteClaudeProfileSettingsAnswered(session, 'a', 1)
  const outgoing = new Map<string, { profile: typeof profile; priority: boolean }>()
  requeueYieldedClaudeProfileSettings(session, outgoing, () => false)
  expect(outgoing.get('a')?.priority).toBe(false)
})

it('keeps the live session ledger bounded to accounts through 100 saves', async () => {
  const ids = Array.from({ length: 200 }, (_, index) => `a${index}`)
  const exited = deferred()
  const messages: Parameters<ClaudeProfileSettingsSessionHandle['post']>[0][] = []
  const propagation = new ClaudeProfileSettingsPropagation({
    ready: Promise.resolve(),
    dataRoot: root,
    userHome: () => join(root, 'personal'),
    userConfigDir: () => undefined,
    accountIds: () => ids,
    describe: (id) =>
      describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' }),
    hooksEnabled: () => false,
    claudeVersion: async () => undefined,
    openSession: async () => ({
      post: (message) => {
        messages.push(message)
        if (message.type === 'close') {
          exited.resolve()
        }
      },
      onMessage: () => {},
      terminate: exited.resolve,
      exited: exited.promise
    })
  })
  try {
    void propagation.syncAll()
    await expect.poll(() => messages.filter((message) => message.type === 'sync').length).toBe(1)
    for (let save = 1; save < 100; save++) {
      void propagation.syncAll()
      await settleMessages()
    }
    await expect.poll(() => messages.filter((message) => message.type === 'sync').length).toBe(100)
    const live = propagation as unknown as { session: ClaudeProfileSettingsSessionState | null }
    expect(live.session?.unanswered.size).toBeLessThanOrEqual(ids.length)
    expect(
      [...live.session!.unanswered.values()].every((entry) => typeof entry.latestSeq === 'number')
    ).toBe(true)
  } finally {
    propagation.dispose()
    await exited.promise
  }
})

it('puts the unfinished suffix ahead of saves that arrive while handing over', () => {
  const profiles = ['a', 'b', 'c'].map((id) =>
    describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  )
  const session: ClaudeProfileSettingsSessionState = {
    handle: { post: () => {}, onMessage: () => {}, terminate: () => {}, exited: Promise.resolve() },
    closing: true,
    lastSent: 1,
    drops: new Map(),
    openedAt: 0,
    // a completed before close; b and c must resume before the save's a.
    unanswered: new Map(
      profiles
        .slice(1)
        .map((profile) => [profile.accountId, { profile, latestSeq: 1, launchSeq: undefined }])
    ),
    yielded: true
  }
  const outgoing = new Map([
    ['a', { profile: profiles[0], priority: false }],
    ['b', { profile: profiles[1], priority: false }],
    ['c', { profile: profiles[2], priority: false }]
  ])
  requeueYieldedClaudeProfileSettings(session, outgoing, () => false)
  expect([...outgoing.keys()]).toEqual(['b', 'c', 'a'])
})

it('syncs settings when a terminal refreshes its account', async () => {
  const { router, homes, editBase, accountSettings } = setUp({ ids: ['a'], activeId: 'a' })
  editBase({ model: 'one' })
  router.terminalEnv()
  await expect.poll(() => existsSync(join(homes[0], 'settings.json'))).toBe(true)
  expect(accountSettings(homes[0])).toEqual({ model: 'one' })
})

it('admits no work after quit', async () => {
  const { router, editBase, profile, sessions } = setUp({ ids: ['a'] })
  editBase({ model: 'x' })
  router.settings.dispose()
  expect(await router.settings.sync(profile('a'))).toBeNull()
  await router.settings.syncAll()
  expect(sessions.opened).toBe(0)
})
