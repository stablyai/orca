import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeStateFile } from '../claude-accounts/sign-in/claude-account-folder'
import { createClaudeAccountRouting } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { measureClaudeAccount } from './session-account-measurement'
import { telemetryEventSampleRate } from './event-sampling'
import { flushSessionStarts } from './pending-session-starts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { automaticAccountSwitchEventSchemas as schemas } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import * as client from './client'
import {
  chatStart,
  chatTurn,
  runningAccount,
  startRefused,
  terminalStart,
  terminalHook
} from './existing-session-start'

const capture = vi.fn()
const settings = getDefaultSettings('/test')
const record = agentSessionRecordFixture({
  sessionId: 'private',
  providerHandleChain: [
    {
      linkId: 'private',
      handle: claudeProviderHandle('private', null),
      origin: 'created',
      mintedAtFence: 1,
      observedAt: 1
    }
  ],
  launchedAccount: {
    route: 'managed',
    accountId: 'a',
    fence: 1,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/a' }
  }
})
beforeEach(() => {
  settings.claudeManagedAccounts = ['a', 'b', 'c'].map((id) => ({
    id,
    email: `${id}@example.test`,
    managedAuthPath: `/${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    authMethod: 'subscription-oauth'
  }))
  settings.activeClaudeManagedAccountIdsByRuntime = {
    host: 'b',
    wsl: {},
    hostPick: { id: 'b', by: 'person' }
  }
  settings.telemetry = { installId: 'local', existedBeforeTelemetryRelease: false }
  vi.spyOn(client, 'sessionStartStore').mockReturnValue({
    getSettings: () => settings,
    updateSettings: (patch) => {
      return Object.assign(settings, patch)
    }
  })
  vi.spyOn(client, 'isTelemetryEnabled').mockReturnValue(true)
  vi.spyOn(client, 'track').mockImplementation(capture)
})
afterEach(() => {
  flushSessionStarts()
  vi.useRealTimers()
  vi.restoreAllMocks()
  capture.mockClear()
})

it('uses the child reply, fences old turns, and publishes only closed labels once', async () => {
  chatStart(record)
  runningAccount('private', 1, async () => ({ actual: 'b' }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only published root item bodies are read.
  const commit = {
    publication: { items: [{ body: { kind: 'turn', state: 'done', outcome: 'success' } }] }
  } as unknown as Parameters<typeof chatTurn>[2]
  chatTurn('private', 0, commit)
  await new Promise((resolve) => setImmediate(resolve))
  expect(capture).not.toHaveBeenCalled()
  chatTurn('private', 1, commit)
  chatTurn('private', 1, commit)
  await new Promise((resolve) => setImmediate(resolve))
  const event = {
    provider: 'claude',
    surface: 'chat',
    last_pick: 'person',
    wanted: 'own',
    ran_on: 'current',
    first_turn: 'completed',
    reason: undefined
  }
  expect(capture.mock.calls).toEqual([['existing_session_started', event]])
  expect(schemas.existing_session_started.safeParse(event).success).toBe(true)
  expect(schemas.existing_session_started.safeParse({ ...event, email: 'private' }).success).toBe(
    false
  )
  expect(schemas.existing_session_started.safeParse({ ...event, reason: '/private' }).success).toBe(
    false
  )
})
it('measures the new terminal hook, sampling selected starts but keeping mismatches', () => {
  settings.activeClaudeManagedAccountIdsByRuntime!.hostPick = { id: 'b', by: 'automatic' }
  function run(actual: string, owner = 'a') {
    terminalStart('claude', `/${owner}/projects/x/saved.jsonl`, 'token')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only live hook identity and the first settled turn are read.
    const row = {
      launchToken: 'token',
      turnEndedAt: 42,
      payload: { agentType: 'claude', mainAgent: { state: 'done', outcome: 'success' } }
    } as unknown as Parameters<typeof terminalHook>[0]
    terminalHook({ ...row, launchToken: 'stale' }, '/a/projects/x/foo.jsonl')
    terminalHook(row, `/${actual}/projects/x/live.jsonl`)
  }

  run('a')
  expect(capture.mock.calls[0]?.[1]).toMatchObject({
    surface: 'terminal',
    wanted: 'current',
    ran_on: 'own'
  })
  run('c')
  expect(capture.mock.calls[1]?.[1]).toMatchObject({ wanted: 'current', ran_on: 'other' })

  for (const owner of ['a', 'b', 'unknown']) {
    run('b', owner)
    expect(capture.mock.calls.at(-1)?.[1]).toMatchObject({ wanted: 'current', ran_on: 'current' })
  }
  expect(capture).toHaveBeenCalledTimes(5)
  const rate = (props: Record<string, unknown>) =>
    telemetryEventSampleRate(
      'existing_session_started',
      props,
      Date.now(),
      () => settings.telemetry
    )
  for (const [, event] of capture.mock.calls) {
    expect(rate(event)).toBe(0.05)
  }
  settings.activeClaudeManagedAccountIdsByRuntime!.hostPick = { id: 'b', by: 'person' }
  for (const ran_on of ['unknown', 'not_started', 'own', 'current']) {
    expect(rate({ wanted: 'own', ran_on })).toBe(0.05)
  }
  vi.useFakeTimers()
  run('c')
  run('c')
  expect(capture).toHaveBeenCalledTimes(6)
  expect(rate(capture.mock.calls[5][1])).toBe(1)
  vi.advanceTimersByTime(86_400_000)
  run('c')
  expect(capture).toHaveBeenCalledTimes(7)
})
it('does not leak refusal details, inspect a single account or emit after opt out', () => {
  const failure = Object.assign(new Error('private'), { reason: 'removed' })
  startRefused(chatStart(record), failure)
  expect(capture.mock.calls[0]?.[1]).toMatchObject({
    reason: 'removed',
    ran_on: 'not_started',
    first_turn: 'refused'
  })
  const pending = chatStart(record)
  vi.mocked(client.isTelemetryEnabled).mockReturnValue(false)
  startRefused(pending, failure)
  expect(chatStart(record)).toBeUndefined()
  vi.mocked(client.isTelemetryEnabled).mockReturnValue(true)
  settings.claudeManagedAccounts?.splice(1)
  expect(chatStart(record)).toBeUndefined()
  expect(capture.mock.calls).toHaveLength(1)
})

it('drops cancelled and superseded starts and distinguishes a long turn from an idle chat', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  startRefused(chatStart(record), new Error('cancelled'))
  chatStart(record)
  chatStart(record)
  runningAccount('private', 1, async () => ({ oldCli: true }))
  await new Promise((resolve) => setImmediate(resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only published root item bodies are read.
  const commit = {
    publication: { items: [{ body: { kind: 'turn', state: 'running' } }] }
  } as unknown as Parameters<typeof chatTurn>[2]
  chatTurn('private', 1, commit)
  vi.advanceTimersByTime(300000)
  expect(capture.mock.calls).toEqual([
    [
      'existing_session_started',
      expect.objectContaining({ first_turn: 'running', ran_on: 'unknown', reason: 'old_cli' })
    ]
  ])
})

it('distinguishes System default, a verified login and a CLI without account reporting', async () => {
  const root = mkdtempSync(join(tmpdir(), 'session-start-'))
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no launch')
  })
  try {
    const email = 'a@example.test'
    const launch = { launchExternalAuth: {}, claudeConfigDir: accounts.systemHome.path }
    const facts = { initialization: { account: { email } }, init: null }
    expect(await measureClaudeAccount(launch, facts)).toEqual({ actual: null })
    launch.claudeConfigDir = accounts.homeA.path
    const user = { id: 'stable', organizationUuid: 'org' }
    settings.claudeManagedAccounts![1].claudeUser = user
    writeFileSync(
      claudeStateFile(launch.claudeConfigDir),
      JSON.stringify({
        oauthAccount: { emailAddress: email, accountUuid: user.id, organizationUuid: 'org' }
      })
    )
    expect(await measureClaudeAccount(launch, facts)).toEqual({ actual: 'b' })
    expect(
      await measureClaudeAccount(launch, {
        ...facts,
        initialization: { account: { email: 'different' } }
      })
    ).toEqual({})
    expect(
      await measureClaudeAccount(launch, {
        ...facts,
        init: {
          message: { claude_code_version: '2.1.68' },
          providerSessionId: 'test',
          uuid: null,
          model: null
        }
      })
    ).toEqual({ oldCli: true })
  } finally {
    accounts.uninstall()
    rmSync(root, { recursive: true, force: true })
  }
})
