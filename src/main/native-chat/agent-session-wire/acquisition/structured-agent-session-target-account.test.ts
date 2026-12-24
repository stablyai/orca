import {
  bindTarget,
  verifiedSuccessor
} from '../host/structured-agent-session-account-move-transition'
import { setup, captureSpawn } from './structured-agent-session-target-account.test-fixture'
import { verifyClaudeTargetAuth } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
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
import { eventually } from '../host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const login = (emailAddress: string) => JSON.stringify({ oauthAccount: { emailAddress } })

it('binds the Claude launch to a saved profile independently of selection and replay authority', async () => {
  const { accounts, resolve, input, dispose } = await setup()
  try {
    await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
    const launch = await resolve(input)
    expect(launch.accountRecipe).toEqual({
      route: 'managed',
      accountId: 'b',
      home: accounts.homeB.path
    })
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe(accounts.homeB.path)
    expect(launch.resumesTranscript).toBe(true)
    await expect(resolve({ ...input, accountFence: accounts.homeA })).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
    await expect(
      resolve({ ...input, targetAccount: { accountId: null, current: () => false } })
    ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    const system = await resolve({
      ...input,
      targetAccount: { accountId: null, current: () => true }
    })
    expect(system.accountRecipe).toMatchObject({ route: 'system', home: accounts.systemHome.path })
    accounts.removeAccount('b')
    await expect(resolve(input)).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
  } finally {
    await dispose()
  }
})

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
    const targetAccount = bindTarget(session, { ...input.targetAccount, current: () => current })
    const attach = () => host.attach(QUEUED_RIG_CALLER, params, { targetAccount })
    expect(await attach()).toMatchObject({ ok: true })
    expect(store.requireWritableRecord(SESSION).launchedAccount?.route).toBe('system')
    await eventually(() =>
      expect(verifiedSuccessor(targetAccount, session, store.getRecord(SESSION))).toBe(true)
    )
    current = false
    expect(verifiedSuccessor(targetAccount, session, store.getRecord(SESSION))).toBe(false)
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

it('checks the covered login in the folder actually launched', async () => {
  const { accounts, rig, overlay, resolve, input, dispose } = await setup()
  try {
    await writeFile(claudeStateFile(undefined, join(rig.root, 'personal')), login('b@example.test'))
    overlay.CLAUDE_CONFIG_DIR = accounts.homeA.path
    const file = claudeStateFile(accounts.homeA.path)
    await writeFile(file, login('a@example.test'))
    await expect(resolve(input)).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
    await writeFile(file, login('b@example.test'))
    const spawn = await captureSpawn(resolve, input)
    await writeFile(file, login('other@example.test'))
    await expect(spawn.beforeSpawn!(spawn.cwd, spawn.env!)).rejects.toMatchObject({
      reason: 'claudeAccountFolderMissing'
    })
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

it('requires first-party startup evidence before accepting the account', async () => {
  const check = (account: object, effective: object | null) =>
    verifyClaudeTargetAuth(
      {
        initializationResult: async () => ({ account }),
        getSettings: async () => effective && { effective }
      },
      { seen: () => null },
      undefined
    )
  const firstParty = { apiProvider: 'firstParty', tokenSource: 'claude.ai' }
  await expect(check(firstParty, {})).resolves.toBeUndefined()
  await expect(check({ tokenSource: 'none', apiKeySource: 'none' }, null)).rejects.toMatchObject({
    retry: 'safe',
    replayOnce: 'claude-no-login',
    fact: { kind: 'notSignedIn' }
  })
  const refusal = { reason: 'managedAccountEnvOverride' }
  await expect(
    check({ tokenSource: 'none', apiKeySource: '/login managed key' }, {})
  ).rejects.toMatchObject(refusal)
  await expect(check(firstParty, null)).rejects.toMatchObject(refusal)
  await expect(check(firstParty, { apiKeyHelper: 'fake' })).rejects.toMatchObject(refusal)
  await expect(check({ apiKeySource: 'apiKeyHelper' }, {})).rejects.toMatchObject(refusal)
  await expect(check({ apiProvider: 'mantle' }, {})).rejects.toMatchObject(refusal)
  await expect(check(firstParty, { env: { ANTHROPIC_AUTH_TOKEN: 'fake' } })).rejects.toMatchObject(
    refusal
  )
})
