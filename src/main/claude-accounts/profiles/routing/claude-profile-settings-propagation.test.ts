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
import {
  readClaudeProfileSettingsSource,
  syncClaudeProfileAccountSettings
} from '../setup/claude-profile-settings-session'
import {
  inProcessSettingsSessions,
  inProcessSetup
} from '../setup/claude-profile-settings-session.test-support'
import {
  claudeAccountSettingsWriterWaiting,
  serializeClaudeAccountSettingsWrites
} from './claude-account-settings-writes'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'
import {
  ClaudeProfileSettingsPropagation,
  type ClaudeProfileSettingsPropagationDeps
} from './claude-profile-settings-propagation'
import { ClaudeProfileSettingsPassJoin } from './claude-profile-settings-waiters'

let root: string
const chains = new Set<ClaudeProfileSettingsPropagation>()

beforeEach(() => {
  // Real path: the watch must match link targets without the temp folder's own link.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'claude-profile-settings-propagation-')))
})

afterEach(() => {
  for (const chain of chains) {
    chain.dispose()
  }
  chains.clear()
  rmSync(root, { recursive: true, force: true })
})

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
  chains.add(router.settings)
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
  openSession: ClaudeProfileSettingsPropagationDeps['openSession'],
  stallMs = 10,
  ids = ['a']
): ClaudeProfileSettingsPropagation {
  return new ClaudeProfileSettingsPropagation({
    ready: Promise.resolve(),
    dataRoot: root,
    userHome: () => join(root, 'personal'),
    userConfigDir: () => undefined,
    accountIds: () => ids,
    describe: (id) =>
      describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' }),
    hooksEnabled: () => false,
    claudeVersion: async () => undefined,
    openSession,
    stallMs
  })
}

it.each(['exit', 'drain', 'stall'])('settles a dispatched turn on worker %s', async (reason) => {
  const exit = deferred()
  let terminated = false
  const sent = Promise.withResolvers<number>()
  let receive: ((message: ClaudeProfileSettingsSessionOutput) => void) | undefined
  const chain = bareChain(
    async () => ({
      post: (message) => {
        if (message.type === 'sync') {
          sent.resolve(message.seq)
        } else if (message.type === 'close') {
          exit.resolve()
        }
      },
      onMessage: (listener) => {
        receive = listener
      },
      terminate: () => {
        terminated = true
      },
      exited: exit.promise
    }),
    reason === 'stall' ? 20 : 60_000
  )
  const result = chain.syncAll()
  try {
    const seq = await sent.promise
    receive?.({ type: 'drained', seq: 0 })
    let themeWrote = false
    const theme = serializeClaudeAccountSettingsWrites(async () => {
      themeWrote = true
    })
    await settleMessages()
    expect(themeWrote).toBe(false)
    if (reason === 'drain') {
      receive?.({ type: 'drained', seq })
    } else {
      if (reason === 'stall') {
        // Keep the test event loop alive while the worker's unref'ed stall timer runs.
        await expect.poll(() => terminated).toBe(true)
        expect(themeWrote).toBe(false)
      }
      exit.resolve()
    }
    expect(await result).toBe(false)
    await theme
    expect(themeWrote).toBe(true)
  } finally {
    chain.dispose()
    exit.resolve()
  }
})

it('withdraws the queued writer turn when its session exits before it can post', async () => {
  const acquired = deferred()
  const release = deferred()
  const exit = deferred()
  const writer = serializeClaudeAccountSettingsWrites(async () => {
    acquired.resolve()
    await release.promise
  })
  const chain = bareChain(async () => ({
    post: (message) => {
      expect(message.type).not.toBe('sync')
    },
    onMessage: () => {},
    terminate: exit.resolve,
    exited: exit.promise
  }))
  try {
    await acquired.promise
    const pass = chain.syncAll()
    await expect.poll(claudeAccountSettingsWriterWaiting).toBe(true)
    exit.resolve()
    expect(await pass).toBe(false)
    expect(claudeAccountSettingsWriterWaiting()).toBe(false)
  } finally {
    chain.dispose()
    exit.resolve()
    release.resolve()
    await writer
  }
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
  const empty = join.join([], 1, 1)
  const first = join.join(['a', 'b'], 1, 2)
  await Promise.resolve()
  const second = join.join(['b'], 2, 3)
  expect(first).toBe(empty)
  expect(second).toBe(first)
  expect(join.suspend(2)).toBe(false)
  join.settle('a', 1, { surfaces: {}, warnings: [] })
  join.settle('b', 1, { surfaces: {}, warnings: [] })
  expect(join.waiting).toBe(1)
  join.settle('b', 2, null)
  expect(await first).toBe(false)
})

it('holds only pending requests however many saves join a pass', async () => {
  for (const accounts of [5, 50]) {
    const join = new ClaudeProfileSettingsPassJoin()
    const ids = Array.from({ length: accounts }, (_, index) => `a${index}`)
    const pass = join.join(ids, 0, 0)
    // Ten saves per account: each finishes one account's request and asks it again.
    for (let save = 0; save < 10 * accounts; save++) {
      const id = ids[save % accounts]
      join.settle(id, save, { surfaces: {}, warnings: [] })
      expect(join.join([id], save + 1, save + 1)).toBe(pass)
      expect(join.waiting).toBeLessThanOrEqual(accounts)
    }
    ids.forEach((id) => join.settle(id, 10 * accounts, { surfaces: {}, warnings: [] }))
    expect(await pass).toBe(true)
  }
})

it.each([20, 200])(
  'releases the writer between accounts in a busy %i-account session',
  async (count) => {
    const ids = Array.from({ length: count }, (_, index) => `busy${index}`)
    const firstReply = deferred()
    const release = deferred()
    const sessions = inProcessSettingsSessions({
      holdOutput: (message) => {
        if (message.type === 'account' && sessions.synced.length === 1) {
          firstReply.resolve()
          return release.promise
        }
        return undefined
      }
    })
    const { router, editBase } = setUp({ ids, sessions })
    editBase({ model: 'initial' })
    const pass = router.settings.syncAll()
    await firstReply.promise
    const competingWriter = serializeClaudeAccountSettingsWrites(async () => sessions.synced.length)
    release.resolve()
    expect(await competingWriter).toBe(1)
    expect(await pass).toBe(true)
    expect(sessions.synced).toEqual(ids)
    expect(sessions.opened).toBe(1)
  }
)

it('serves a launch next through 200 coalesced background saves in one drain', async () => {
  const ids = Array.from({ length: 200 }, (_, index) => `a${index}`)
  const launchId = ids.at(-1)!
  const olderReply = deferred()
  const release = deferred()
  const sessions = inProcessSettingsSessions({
    holdOutput: (message) => {
      if (message.type === 'account' && sessions.synced.length === 1) {
        olderReply.resolve()
        return release.promise
      }
      return undefined
    }
  })
  const { router, editBase, profile, accountSettings } = setUp({ ids, sessions })
  editBase({ model: 'old' })
  const pass = router.settings.syncAll()
  await olderReply.promise
  editBase({ model: 'new' })
  const launch = router.settings.sync(profile(launchId))
  for (let save = 0; save < 200; save++) {
    expect(router.settings.syncAll()).toBe(pass)
  }
  release.resolve()
  expect(await launch).toMatchObject({ warnings: [] })
  expect(sessions.synced.slice(0, 2)).toEqual([ids[0], launchId])
  expect(accountSettings(profile(launchId).home)).toEqual({ model: 'new' })
  expect(await pass).toBe(true)
  // The first account became dirty during its write and rejoins at the tail; the rest run once.
  expect(sessions.synced).toEqual([ids[0], launchId, ...ids.slice(1, -1), ids[0]])
  expect(sessions.opened).toBe(1)

  await settleMessages()
  editBase({ model: 'next cycle' })
  expect(await router.settings.syncAll()).toBe(true)
  expect(sessions.opened).toBe(2)
})

it('completes each pending background account within four turns per account under steady launches', async () => {
  const ids = Array.from({ length: 12 }, (_, index) => `background${index}`)
  const sessions = inProcessSettingsSessions({
    holdOutput: (message) => {
      if (message.type === 'account' && sessions.synced.length <= ids.length * 4) {
        void router.settings.sync(profile('launch'))
      }
      return undefined
    }
  })
  const { router, editBase, profile } = setUp({ ids: ['launch', ...ids], sessions })
  editBase({ model: 'x' })
  const pass = router.settings.syncAll()
  void router.settings.sync(profile('launch'))
  expect(await pass).toBe(true)
  expect(sessions.synced.slice(0, ids.length * 4)).toEqual(
    ids.flatMap((id) => ['launch', 'launch', 'launch', id])
  )
  expect(sessions.opened).toBe(1)
})

it('suspends a 2,000-account pass on the first unknown without scanning pending launches', async () => {
  const ids = Array.from({ length: 2000 }, (_, index) => `a${index}`)
  const sessions = inProcessSettingsSessions()
  const chain = bareChain(sessions.open, 60_000, ids)
  chains.add(chain)
  const dirty = chain['dirty']
  const get = dirty.get.bind(dirty)
  let lookups = 0
  dirty.get = (id) => {
    lookups++
    return get(id)
  }
  const pass = chain.syncAll()
  const launchIds = ids.slice(0, -1)
  const launches = launchIds.map((id) =>
    chain.sync(describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' }))
  )
  expect(await pass).toBe(false)
  expect(sessions.synced).toEqual([ids[0]])
  expect(
    (await Promise.all(launches)).every((report) => report?.surfaces['settings.json'] === 'unknown')
  ).toBe(true)
  expect(lookups).toBe(launchIds.length)
  expect(sessions.synced).toEqual(launchIds)
  expect(sessions.opened).toBe(1)

  const base = join(root, 'personal', '.claude')
  mkdirSync(base, { recursive: true })
  writeFileSync(join(base, 'settings.json'), '{"model":"new"}')
  await settleMessages()
  expect(await chain.syncAll()).toBe(true)
  expect(sessions.synced.slice(launchIds.length)).toEqual(ids)
  expect(sessions.opened).toBe(2)
})

it('unlinks expired and removed setup turns while the writer is still held', async () => {
  const acquired = deferred()
  const release = deferred()
  const writer = serializeClaudeAccountSettingsWrites(async () => {
    acquired.resolve()
    await release.promise
  })
  const { router, profile } = setUp({ ids: [] })
  try {
    await acquired.promise
    const expired = Array.from({ length: 200 }, () => deferred())
    const queued = expired.map((worker) =>
      router.settings.setupTurn(profile('a'), true, worker.promise)
    )
    expect(claudeAccountSettingsWriterWaiting()).toBe(true)
    expired.forEach((worker) => worker.resolve())
    expect((await Promise.all(queued)).every((turn) => turn.kind === 'skip')).toBe(true)
    expect(claudeAccountSettingsWriterWaiting()).toBe(false)

    const removed = deferred()
    const turn = router.settings.setupTurn(profile('a'), true, removed.promise)
    expect(claudeAccountSettingsWriterWaiting()).toBe(true)
    await router.settings.beginRemoval('a')
    expect(await turn).toMatchObject({ kind: 'skip' })
    expect(claudeAccountSettingsWriterWaiting()).toBe(false)
    removed.resolve()
  } finally {
    release.resolve()
    await writer
  }
})

it.each(['missing', 'malformed', 'unreadable'])(
  'suspends dirty accounts with %s defaults and resumes on a save',
  async (kind) => {
    const { router, editBase, profile, homes, sessions } = setUp()
    editBase({ model: 'old' })
    expect(await router.settings.syncAll()).toBe(true)
    await settleMessages()
    const data = {
      dataRoot: root,
      userHome: join(root, 'personal'),
      userConfigDir: undefined,
      hooks: true,
      claudeVersion: undefined
    }
    const file = join(data.userHome, '.claude', 'settings.json')
    const snapshots = homes.flatMap((home) => [
      join(home, 'settings.json'),
      join(home, '..', 'settings-sync.json')
    ])
    const before = snapshots.map((path) => readFileSync(path, 'utf8'))
    rmSync(file)
    if (kind === 'malformed') {
      writeFileSync(file, '{')
    } else if (kind === 'unreadable') {
      mkdirSync(file)
    }
    let hooks = 0
    const source = await readClaudeProfileSettingsSource(data, async () => undefined)
    const skip = await syncClaudeProfileAccountSettings(data, profile('a'), source, () => {
      hooks++
    })
    expect(skip.surfaces['settings.json']).toBe('unknown')
    // Agent status keeps working: hooks are installed whatever state the System file is in.
    expect(hooks).toBe(1)
    expect(skip.surfaces.hooks).toBe('merged')
    expect(await router.settings.syncAll()).toBe(false)
    await settleMessages()
    expect(snapshots.map((path) => readFileSync(path, 'utf8'))).toEqual(before)
    expect(sessions.synced).toEqual(['a', 'b', 'a'])
    expect(sessions.opened).toBe(2)
    if (kind === 'unreadable') {
      rmSync(file, { recursive: true })
    }
    editBase({ model: 'new' })
    expect(await router.settings.syncAll()).toBe(true)
    expect(sessions.synced).toEqual(['a', 'b', 'a', 'a', 'b'])
    expect(
      homes.map((home) => JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')))
    ).toEqual([{ model: 'new' }, { model: 'new' }])
  }
)

it('installs no more hooks from a running pass once the user removes or declines them', async () => {
  let hooksEnabled = true
  const opened: { hooks: boolean; accounts: string[] }[] = []
  const ids = ['a', 'b', 'c', 'd']
  const chain = new ClaudeProfileSettingsPropagation({
    ready: Promise.resolve(),
    dataRoot: root,
    userHome: () => join(root, 'personal'),
    userConfigDir: () => undefined,
    accountIds: () => ids,
    describe: (id) =>
      describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' }),
    hooksEnabled: () => hooksEnabled,
    claudeVersion: async () => undefined,
    openSession: async (data) => {
      const session: (typeof opened)[number] = { hooks: data.hooks, accounts: [] }
      opened.push(session)
      const listeners: ((message: ClaudeProfileSettingsSessionOutput) => void)[] = []
      const exited = Promise.withResolvers<void>()
      return {
        post: (message) => {
          if (message.type === 'close') {
            setImmediate(() => exited.resolve())
            return
          }
          session.accounts.push(message.profile.accountId)
          // The user presses Remove right after the pass sends its first account.
          hooksEnabled = false
          const { seq, profile } = message
          const report = { surfaces: {}, warnings: [] }
          const reply = { type: 'account' as const, accountId: profile.accountId, seq, report }
          setImmediate(() => listeners.forEach((listener) => listener(reply)))
        },
        onMessage: (listener) => listeners.push(listener),
        terminate: () => exited.resolve(),
        exited: exited.promise
      }
    }
  })
  chains.add(chain)
  expect(await chain.syncAll()).toBe(true)
  // Only the account already sent could get hooks; every later one goes to a hooks-off worker.
  expect(opened[0]).toMatchObject({ hooks: true, accounts: [expect.any(String)] })
  expect(opened.slice(1).every((session) => !session.hooks)).toBe(true)
  expect(opened.flatMap((session) => session.accounts).sort()).toEqual(ids)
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
