import {
  followRestartSelection,
  settleRestartSelection
} from '../delivery/structured-agent-session-input-readiness'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { attachStartupAttemptFields } from './structured-agent-session-attach-context'
import { bindTarget } from '../host/structured-agent-session-account-move-transition'
import { claudeProfileMissing } from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import * as routes from '../../../runtime/agent-session/launch/structured-agent-account-route'
import {
  KEPT_CHAT_METHODS,
  sendKeptMessages
} from '../../../runtime/rpc/methods/accounts/kept-chat-methods'
import * as gate from '../../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { AgentSessionAcquisitionRefusal } from '../providers/structured-agent-session-adapter-errors'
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
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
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
    await expect(check({ ANTHROPIC_API_KEY: 'fake' })).rejects.toMatchObject({
      reason: 'managedAccountEnvOverride'
    })
    const settings = join(accounts.homeB.path, 'settings.json')
    await writeFile(settings, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'fake' } }))
    await expect(check()).rejects.toMatchObject({ reason: 'managedAccountEnvOverride' })
    await writeFile(settings, '{}')
    await expect(check()).resolves.toBeUndefined()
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

it('keeps an untrusted folder restricted when the start names an account', async () => {
  const { accounts, resolve, input, dispose } = await setup()
  try {
    await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
    const spawn = await captureSpawn(
      async (request) => ({
        ...(await resolve(request)),
        beforeSpawn: async () => ({ settingSources: ['user'] })
      }),
      input
    )
    await expect(spawn.beforeSpawn!(spawn.cwd, spawn.env!)).resolves.toEqual({
      settingSources: ['user']
    })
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

/** A chat that ran on account a, now removed, with b selected and `texts` returned unsent. */
async function chatOnRemovedAccount(texts: readonly string[]) {
  const fixture = await setup()
  const { rig, accounts, report } = fixture
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockImplementation((p) => p === 'claude')
  const rest = async () => {
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await rig.host.serialize(SESSION, () =>
      rig.host
        .collaboratorsForTests()
        .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
  }
  const home = accounts.homeA.path
  await writeFile(claudeStateFile(home), login('a@example.test'))
  report({ route: 'managed', accountId: 'a', home })
  await rest()
  const params = hostTestAttachParams(rig.store.requireWritableRecord(SESSION).lease.runtimeFence, {
    agent: 'claude',
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
    providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null }
  })
  expect(
    await rig.host.attach(QUEUED_RIG_CALLER, params, {
      targetAccount: { accountId: 'a', current: () => true }
    })
  ).toMatchObject({ ok: true })
  await rest()
  accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
    host: 'b',
    wsl: {},
    hostPick: { id: 'b', by: 'person', keep: true }
  }
  accounts.removeAccount('a')
  await writeFile(claudeStateFile(accounts.homeB.path), login('b@example.test'))
  const ids: string[] = []
  for (const text of texts) {
    rig.failNextStart(claudeProfileMissing())
    const fence = rig.store.requireWritableRecord(SESSION).lease.runtimeFence
    const sent = rig.send(text, undefined, { fence })
    await sent.result
    await eventually(async () =>
      expect(await rig.drafts()).toContainEqual({ messageId: sent.id, state: 'returned' })
    )
    ids.push(sent.id)
  }
  report({
    route: 'managed',
    accountId: 'b',
    home: accounts.homeB.path
  })
  return { ...fixture, ids }
}

/** One press, as the window sends it: the shown messages with the fingerprints it showed. */
async function press(
  rig: Awaited<ReturnType<typeof setup>>['rig'],
  ids: readonly string[],
  shown?: { messageId: string; fingerprint: string }[],
  spent = false
) {
  const queue = rig.journal().queuedMessages
  const messages =
    shown ??
    (await Promise.all(
      ids.map(async (messageId) => ({
        messageId,
        fingerprint: (await queue.get(messageId))!.fingerprint
      }))
    ))
  return sendKeptMessages(rig.host, {
    sessionId: SESSION,
    accountId: 'b',
    messages,
    caller: QUEUED_RIG_CALLER,
    operationId: hostTestOperationId(),
    workerActive: () => false,
    spentUntil: () => (spent ? null : undefined)
  })
}

const pick = (id: string, keep: boolean) => ({
  host: id,
  wsl: {},
  hostPick: { id, by: 'person' as const, ...(keep ? { keep: true as const } : {}) }
})

it('refuses the message when another account is picked between the press and its start', async () => {
  const { rig, accounts, ids, dispose } = await chatOnRemovedAccount(['first'])
  try {
    accounts.settings.claudeManagedAccounts.push({
      ...accounts.savedAccount('b')!,
      id: 'c',
      email: 'c@example.test'
    })
    const release = rig.holdNextStart()
    const starts = rig.starts.mock.calls.length
    const sent = press(rig, ids)
    await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(starts + 1))
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = pick('c', false)
    release()
    await sent
    await eventually(async () =>
      expect(await rig.drafts()).toEqual([{ messageId: ids[0], state: 'returned' }])
    )
    expect(rig.dispatch).not.toHaveBeenCalled()
    expect(rig.store.requireWritableRecord(SESSION).launchedAccount?.accountId).toBe('a')
  } finally {
    await dispose()
  }
})

it('sends nothing and leaves the chat alone when its text changed or the account is full', async () => {
  const { rig, ids, dispose } = await chatOnRemovedAccount(['first'])
  try {
    const starts = rig.starts.mock.calls.length
    await expect(
      press(rig, ids, [{ messageId: ids[0]!, fingerprint: 'what-the-person-saw' }])
    ).rejects.toThrow()
    await expect(press(rig, ids, undefined, true)).rejects.toThrow('out of usage')
    expect(rig.starts).toHaveBeenCalledTimes(starts)
    expect(await rig.drafts()).toEqual([{ messageId: ids[0], state: 'returned' }])
    expect(rig.store.requireWritableRecord(SESSION).pendingAccountMove).toBeUndefined()
  } finally {
    await dispose()
  }
})

it('lets the shown messages follow in order, once, and stops at one that changed', async () => {
  const { rig, ids, dispose } = await chatOnRemovedAccount(['first', 'second', 'third', 'fourth'])
  try {
    const [first, second, third, fourth] = ids
    expect((await rig.drafts()).map(({ messageId }) => messageId)).toEqual(ids)
    const queue = rig.journal().queuedMessages
    const shown = await Promise.all(
      ids.map(async (messageId) => ({
        messageId,
        fingerprint: (await queue.get(messageId))!.fingerprint
      }))
    )
    const sent = Promise.all([press(rig, ids, shown), press(rig, ids, shown)])
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
    const body = (await queue.get(third!))!.body
    await queue.update({
      messageId: third!,
      text: 'edited meanwhile',
      expectedBodyFingerprint: shown[2]!.fingerprint
    })
    expect((await queue.get(third!))!.body).not.toEqual(body)
    await rig.settleAccepted(await rig.handoffId(first!), 'first')
    await sent
    await eventually(async () => expect(await rig.handoff(second!)).toBeDefined())
    expect(await rig.drafts()).toEqual([
      { messageId: third, state: 'returned' },
      { messageId: fourth, state: 'returned' }
    ])
    expect(rig.store.requireWritableRecord(SESSION).launchedAccount?.accountId).toBe('b')
  } finally {
    await dispose()
  }
})

it('leaves a follower to the press that sent the first message', async () => {
  const { rig, ids, dispose } = await chatOnRemovedAccount(['first', 'second'])
  try {
    const [first, second] = ids
    const fingerprint = async (messageId: string) =>
      (await rig.journal().queuedMessages.get(messageId))!.fingerprint
    const shown = [
      { messageId: first!, fingerprint: await fingerprint(first!) },
      { messageId: second!, fingerprint: await fingerprint(second!) }
    ]
    const winner = press(rig, ids, shown.slice(0, 1))
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
    await rig.settleAccepted(await rig.handoffId(first!), 'first')
    await winner
    await press(rig, ids, shown)
    expect(await rig.drafts()).toEqual([{ messageId: second, state: 'returned' }])
  } finally {
    await dispose()
  }
})

it('blames a failed login on the account it was tried on, not on one picked since', async () => {
  const { rig, accounts, ids, dispose } = await chatOnRemovedAccount(['first'])
  try {
    vi.spyOn(gate, 'requireInstalledStructuredHost').mockResolvedValue(rig.host)
    const runtime = {
      parts: { host: { requireStore: () => ({ getSettings: () => accounts.settings }) } }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only the caller and the settings.
    const ctx = { caller: { kind: 'desktop' }, runtime } as never
    const line = () =>
      KEPT_CHAT_METHODS[0].handler(
        { sessionId: SESSION, messageId: ids[0]!, accountId: null, messages: [] },
        ctx
      )
    rig.failNextStart(new AgentSessionAcquisitionRefusal('signed out', 'notSignedIn'))
    await press(rig, ids)
    await eventually(async () =>
      expect(await rig.drafts()).toEqual([{ messageId: ids[0], state: 'returned' }])
    )
    expect(await line()).toMatchObject({ state: 'signed_out', accountId: 'b' })
    const c = { ...accounts.savedAccount('b')!, id: 'c', email: 'c@example.test' }
    accounts.settings.claudeManagedAccounts = [c]
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = pick('c', true)
    expect(await line()).toMatchObject({ state: 'removed', accountId: 'c' })
  } finally {
    await dispose()
  }
})

it('keeps a returned queued instruction ahead of a later typed instruction', async () => {
  const { rig, dispose } = await chatOnRemovedAccount([])
  try {
    const first = hostTestOperationId()
    rig.failNextStart(claudeProfileMissing())
    await rig.journal().queuedMessages.insert({
      messageId: first,
      body: hostTestMessage('first'),
      deliveryMode: 'queue'
    })
    await eventually(async () =>
      expect(await rig.drafts()).toEqual([{ messageId: first, state: 'returned' }])
    )
    rig.failNextStart(claudeProfileMissing())
    const fence = rig.store.requireWritableRecord(SESSION).lease.runtimeFence
    const second = rig.send('second', undefined, { fence })
    await second.result
    await eventually(async () =>
      expect(await rig.drafts()).toContainEqual({ messageId: second.id, state: 'returned' })
    )
    expect((await rig.drafts()).map((row) => row.messageId)).toEqual([first, second.id])
  } finally {
    await dispose()
  }
})
