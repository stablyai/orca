import {
  followRestartSelection,
  settleRestartSelection
} from '../delivery/structured-agent-session-input-readiness'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { attachStartupAttemptFields } from './structured-agent-session-attach-context'
import { bindTarget } from '../host/structured-agent-session-account-move-transition'
import { setup, captureSpawn } from './structured-agent-session-target-account.test-fixture'
import { writeFile } from 'node:fs/promises'
import * as folder from '../../../claude-accounts/sign-in/claude-account-folder'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { withClaudeConfigDirEnv } from '../../../claude/structured/launch/claude-config-dir-pin'
import { QUEUED_RIG_CALLER } from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { ClaudeStructuredSessionAdapter } from '../../../claude/structured/claude-structured-session-adapter'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
})
afterEach(() => {
  installClaudeAccountPins(undefined)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const login = (emailAddress: string) => JSON.stringify({ oauthAccount: { emailAddress } })

it('pins the overlay before the shell and preserves an explicit default at spawn', async () => {
  const { accounts, rig, overlay, inherited, resolve, input, dispose } = await setup()
  try {
    const targetAccount = { accountId: null, current: () => true }
    const request = { ...input, targetAccount }
    const fallback = await resolve(request)
    expect(fallback.accountRecipe).toEqual({
      route: 'system',
      home: accounts.systemHome.path,
      configDir: null
    })
    inherited.CLAUDE_CONFIG_DIR = join(homedir(), '.claude')
    const shell = await resolve(request)
    expect(shell.env.CLAUDE_CONFIG_DIR).toBe(inherited.CLAUDE_CONFIG_DIR)
    expect(shell.accountRecipe).toEqual({
      route: 'system',
      home: inherited.CLAUDE_CONFIG_DIR,
      configDir: inherited.CLAUDE_CONFIG_DIR
    })
    overlay.CLAUDE_CONFIG_DIR = join(rig.root, 'work')
    const launch = await resolve(request)
    expect(launch.accountRecipe).toEqual({
      route: 'system',
      home: overlay.CLAUDE_CONFIG_DIR,
      configDir: overlay.CLAUDE_CONFIG_DIR
    })
    const spawn = await captureSpawn(resolve, request)
    expect(spawn.env?.CLAUDE_CONFIG_DIR).toBe(overlay.CLAUDE_CONFIG_DIR)
    await expect(spawn.beforeSpawn?.(spawn.cwd, spawn.env!)).resolves.toBeUndefined()
    await expect(spawn.beforeSpawn?.(spawn.cwd, inherited)).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
  } finally {
    await dispose()
  }
})

it('rechecks authority, login and outside credentials in the final spawn environment', async () => {
  const { accounts, resolve, input, dispose } = await setup()
  try {
    await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
    let current = true
    const spawn = await captureSpawn(resolve, {
      ...input,
      targetAccount: { accountId: 'b', current: () => current }
    })
    const check = (env: Record<string, string> = {}) =>
      spawn.beforeSpawn!(spawn.cwd, { ...spawn.env, ...env })
    accounts.select(null)
    await expect(
      check({ ANTHROPIC_CUSTOM_HEADERS: 'X-Trace: test', CLAUDE_CODE_USE_FOUNDRY: '0' })
    ).resolves.toBeUndefined()
    await expect(
      check({ ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer test' })
    ).rejects.toMatchObject({ reason: 'managedAccountEnvOverride' })
    await expect(check({ CLAUDE_CODE_USE_FOUNDRY: '1' })).rejects.toMatchObject({
      reason: 'managedAccountEnvOverride'
    })
    current = false
    await expect(check()).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    current = true
    const read = folder.readClaudeFolderLoginAsync
    vi.spyOn(folder, 'readClaudeFolderLoginAsync').mockImplementationOnce(async (file) => {
      const earlier = await read(file)
      await writeFile(file, login('other@example.test'))
      return earlier
    })
    await expect(check()).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
    await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
    accounts.removeAccount('b')
    await expect(check()).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
  } finally {
    await dispose()
  }
})

it('accepts a covered system proof only for the matching saved login and refuses a replayed target', async () => {
  const { rig, accounts, resolve, input, dispose, report } = await setup()
  try {
    await writeFile(
      claudeStateFile(undefined, join(rig.root, 'personal')),
      JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    )
    const launch = await captureSpawn(resolve, input)
    expect(launch.accountRecipe).toMatchObject({ route: 'system', home: accounts.systemHome.path })
    await expect(
      launch.beforeSpawn?.(launch.cwd, withClaudeConfigDirEnv(launch.env, launch.claudeConfigDir))
    ).resolves.toBeUndefined()
    await expect(
      launch.beforeSpawn!(launch.cwd, { ...launch.env, HOME: rig.root, USERPROFILE: rig.root })
    ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    report(launch.accountRecipe!)
    const { host, store } = rig
    const { sessions, lifetime } = host.collaboratorsForTests()
    const stop = async () => {
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      await host.serialize(SESSION, () =>
        lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      return hostTestAttachParams(store.requireWritableRecord(SESSION).lease.runtimeFence, {
        agent: 'claude',
        provider: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
        providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null }
      })
    }
    const params = await stop()
    const session = sessions.get(SESSION)!
    let current = true
    const { targetAccount, verifiedSuccessor } = bindTarget(session, {
      ...input.targetAccount,
      current: () => current
    })
    const attach = () => host.attach(QUEUED_RIG_CALLER, params, { targetAccount })
    expect(await attach()).toMatchObject({ ok: true })
    expect(store.requireWritableRecord(SESSION).launchedAccount?.route).toBe('system')
    await eventually(() => expect(verifiedSuccessor(session, store.getRecord(SESSION))).toBe(true))
    current = false
    expect(verifiedSuccessor(session, store.getRecord(SESSION))).toBe(false)
    current = true
    expect(await attach()).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'accountSwitchInProgress' } }
    })
    expect(rig.starts).toHaveBeenCalledTimes(2)
    const next = await stop()
    const home = accounts.homeA.path
    await writeFile(claudeStateFile(home), login('a@example.test'))
    report({ route: 'system', home, configDir: home })
    expect(
      await host.attach(QUEUED_RIG_CALLER, next, { targetAccount: input.targetAccount })
    ).toMatchObject({ ok: false })
    expect(rig.starts).toHaveBeenCalledTimes(3)
    expect(store.requireWritableRecord(SESSION).lease.ownerProcess).toBeNull()
  } finally {
    await dispose()
  }
})

it.each([
  ['launch', { CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }],
  ['launch', { CLAUDE_CODE_USE_MANTLE: '1' }],
  ['launch', { CLAUDE_CODE_USE_ANTHROPIC_AWS: '1' }],
  ['launch', { CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1' }],
  ['user', { env: { ANTHROPIC_AUTH_TOKEN: 'fake' } }],
  ['user', { env: { CLAUDE_CODE_USE_FOUNDRY: '1' } }],
  ['user', { apiKeyHelper: 'fake' }],
  ['managed', { env: { CLAUDE_CODE_OAUTH_TOKEN: 'fake' } }],
  ['global', { primaryApiKey: 'fake' }]
] as const)('refuses outside credentials from %s %j', async (source, value) => {
  const { accounts, rig, overlay, resolve, input, dispose } = await setup()
  try {
    const dir = accounts.homeB.path
    const state = { oauthAccount: { emailAddress: 'b@example.test' } }
    if (source === 'launch') {
      Object.assign(overlay, value)
    }
    if (source === 'global') {
      Object.assign(state, value)
    }
    if (source === 'user') {
      await writeFile(join(dir, 'settings.json'), JSON.stringify(value))
    }
    if (source === 'managed') {
      await writeFile(join(rig.root, 'managed-settings.json'), JSON.stringify(value))
    }
    await writeFile(claudeStateFile(dir), JSON.stringify(state))
    await expect(captureSpawn(resolve, input)).rejects.toMatchObject({
      reason: 'managedAccountEnvOverride'
    })
  } finally {
    await dispose()
  }
})

it.each([
  ['its bot is pinned', 'bot'],
  ['it was started with --account', 'launch']
] as const)('starts a chat only on its own sign-in when %s', async (_name, pin) => {
  const { accounts, overlay, resolve, input, dispose } = await setup()
  installClaudeAccountPins({
    bot: (workspaceId) =>
      pin === 'bot' && workspaceId === input.identity.workspaceId ? 'b' : null,
    launch: (sessionId) => (pin === 'launch' && sessionId === SESSION ? 'b' : null)
  })
  await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
  const settingsFile = join(accounts.homeB.path, 'settings.json')
  const { targetAccount: _target, ...request } = input
  const spawned = vi.fn()
  const closed = vi.fn(async () => true)
  const initialized = vi.fn(async () => ({ account: { tokenSource: 'claude.ai' }, models: [] }))
  const stop = new AbortController()
  /** Starts the chat; `effective` is what Claude reports once it has read the project's settings. */
  const start = async (
    effective: Record<string, unknown> = {},
    kept?: object,
    prepared = async () => {}
  ) => {
    const adapter = new ClaudeStructuredSessionAdapter({
      resolveLaunch: resolve,
      readProcessStartTime: async () => 1,
      openConnection: async (launch) => {
        if (!kept) {
          await prepared()
          await launch.beforeSpawn?.(launch.cwd, launch.env ?? {})
        }
        spawned()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acquisition reads only these members of a connection.
        return {
          pid: 4243,
          spawned: Promise.resolve(),
          closed: false,
          exitVerdict: { root: 'exited', tree: 'exited' },
          close: closed,
          initializationResult: initialized,
          getSettings: async () => ({ effective }),
          ...(kept ? { kept } : {})
        } as unknown as Awaited<
          ReturnType<
            NonNullable<
              ConstructorParameters<typeof ClaudeStructuredSessionAdapter>[0]['openConnection']
            >
          >
        >
      }
    })
    return adapter.acquire({ ...request, fence: 1, signal: stop.signal })
  }
  const refused = { reason: 'managedAccountEnvOverride' }
  try {
    await expect(start()).resolves.toMatchObject({ launchAccount: { route: 'managed' } })
    spawned.mockClear()
    overlay.ANTHROPIC_API_KEY = 'fake'
    await expect(start()).rejects.toMatchObject(refused)
    delete overlay.ANTHROPIC_API_KEY
    await writeFile(settingsFile, JSON.stringify({ apiKeyHelper: 'fake' }))
    await expect(start()).rejects.toMatchObject(refused)
    await writeFile(settingsFile, '{}')
    const swapLogin = () => writeFile(claudeStateFile(accounts.homeB.path), login('a@example.test'))
    await expect(start({}, undefined, swapLogin)).rejects.toMatchObject({
      reason: 'claudeBotAccountUnavailable'
    })
    await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
    expect(spawned).not.toHaveBeenCalled()
    const project = { env: { ANTHROPIC_AUTH_TOKEN: 'fake' } }
    await expect(start(project)).rejects.toMatchObject(refused)
    // An agent kept from before a restart is reattached, never closed by this check.
    const kept = { releaseOutput: () => {}, taskIds: [], workCarried: true, launchOutgrown: null }
    await expect(start(project, kept)).resolves.toBeDefined()
    // Claude started but never answers: the start's ceiling, or Stop, still ends it.
    closed.mockClear()
    initialized.mockClear()
    initialized.mockReturnValueOnce(new Promise(() => {}))
    const silent = start()
    await eventually(() => expect(initialized).toHaveBeenCalled())
    stop.abort(new Error('ceiling'))
    await expect(silent).rejects.toThrow('ceiling')
    expect(closed).toHaveBeenCalled()
    installClaudeAccountPins(undefined)
    await expect(start(project)).resolves.toBeDefined()
  } finally {
    await dispose()
  }
})

it('keeps one acquisition authority through a queued handoff and settles only its submission', () => {
  const targetAccount = { accountId: null, current: () => true }
  const session: Pick<StructuredAgentSessionHostSession, 'restartSelection'> = {
    restartSelection: { messageId: 'card', targetAccount, verifiedSuccessor: () => true }
  }
  followRestartSelection(session, {
    origin: 'host',
    clientMessageId: 'submitted',
    queuedMessageId: 'card'
  })
  settleRestartSelection(session, 'card')
  const fields = (
    startedFor: string,
    account?: Parameters<typeof attachStartupAttemptFields>[0]['targetAccount']
  ) => attachStartupAttemptFields({ startedFor, targetAccount: account }, session.restartSelection)
  expect(fields('card')).toEqual({})
  expect(fields('submitted')).toEqual({ targetAccount })
  const explicit = { accountId: 'other', current: () => true }
  expect(fields('other', explicit)).toEqual({ targetAccount: explicit })
  expect(() => fields('submitted', explicit)).toThrow()
  settleRestartSelection(session, 'submitted')
  expect(fields('submitted')).toEqual({})
  const current = () => true
  session.restartSelection = { messageId: 'legacy', current }
  expect(fields('legacy')).toEqual({ restartAccountCurrent: current })
  expect(() => fields('legacy', targetAccount)).toThrow()
})
