import { AgentCliInstallationError } from '../native-chat/agent-launch/agent-cli-installation-error'
import * as routes from '../runtime/agent-session/launch/structured-agent-account-route'
import { LocalHookFollowUp } from '../agent-hooks/server/ingest/local-hook-follow-up'
import type { EnrichedAgentHookEventPayload } from '../agent-hooks/server/rows/status-row-types'
import { publishSpawnAccount } from '../ipc/pty/spawn/spawn-account'
import { readCodexSessionAccountUsage } from '../codex/structured/session-lifecycle/codex-session-account-usage'
import type { CodexSession } from '../codex/structured/session-lifecycle/codex-structured-session-state'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeStateFile } from '../claude-accounts/sign-in/claude-account-folder'
import { createClaudeAccountRouting } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { measureClaudeAccount } from '../claude/structured/startup/claude-account-measurement'
import { telemetryEventSampleRate } from './event-sampling'
import { flushSessionStarts } from './pending-session-starts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { automaticAccountSwitchEventSchemas as schemas } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import * as client from './client'
import { chatStart, chatTurn, runningAccount, startRefused } from './existing-session-start'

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
    hostPick: { id: 'b', by: 'person', keep: true }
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
  expect(capture.mock.calls).toEqual([['existing_session_started', event, 'kept-mismatch']])
  expect(schemas.existing_session_started.safeParse(event).success).toBe(true)
  expect(schemas.existing_session_started.safeParse({ ...event, email: 'private' }).success).toBe(
    false
  )
  expect(schemas.existing_session_started.safeParse({ ...event, reason: '/private' }).success).toBe(
    false
  )
})
it('counts a moved chat as kept on its new account when another one is picked before it starts', async () => {
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockReturnValue(true)
  settings.activeClaudeManagedAccountIdsByRuntime = {
    host: 'c',
    wsl: {},
    hostPick: { id: 'c', by: 'person', keep: true }
  }
  chatStart({ ...record, pendingAccountMove: { accountId: 'b', launchFence: 1 } })
  runningAccount('private', 1, async () => ({ actual: 'b' }))
  await new Promise((resolve) => setImmediate(resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only published root item bodies are read.
  const commit = {
    publication: { items: [{ body: { kind: 'turn', state: 'done', outcome: 'success' } }] }
  } as unknown as Parameters<typeof chatTurn>[2]
  chatTurn('private', 1, commit)
  expect(capture.mock.calls).toMatchObject([
    ['existing_session_started', { wanted: 'own', ran_on: 'own' }]
  ])
  capture.mockClear()
  // The account it was moved to is gone: it asks there, and is never counted on its old one.
  const gone = chatStart({ ...record, pendingAccountMove: { accountId: 'gone', launchFence: 1 } })
  startRefused(gone, Object.assign(new Error('refused'), { reason: 'cannot_check' }))
  expect(capture.mock.calls).toMatchObject([
    ['existing_session_started', { wanted: 'own', ran_on: 'not_started', reason: 'removed' }]
  ])
})
it('measures the new terminal hook, sampling selected starts but keeping mismatches', () => {
  settings.activeClaudeManagedAccountIdsByRuntime!.hostPick = { id: 'b', by: 'automatic' }
  function run(actual: string, owner = 'a') {
    const resumeProviderSession = {
      key: 'session_id',
      id: 'session',
      transcriptPath: `/${owner}/projects/x/saved.jsonl`
    } as const
    publishSpawnAccount(
      {
        args: { cols: 80, rows: 24, launchAgent: 'claude', resumeProviderSession },
        deps: { sendPtySpawnedToRenderer: () => {} },
        result: { id: 'terminal' },
        stablePaneOwner: null,
        launchCommand: 'claude',
        antigravityLaunchAccountId: undefined,
        antigravityLaunchSelectionRevision: 0
      },
      null,
      false,
      null,
      'token'
    )
    const hooks = new LocalHookFollowUp({
      rows: { get: () => undefined },
      applier: { apply: (row) => ({ ...row, receivedAt: 42, stateStartedAt: 42 }) },
      helperKills: { whileApplying: (_event, _at, apply) => apply(() => {}) },
      assistantMessageRetries: { schedule: () => {} },
      stopReplyReads: { follow: () => {} }
    })
    for (const launchToken of ['stale', 'token']) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only live hook identity and the first settled turn are read.
      const row = {
        launchToken,
        turnEndedAt: 42,
        providerSession: {
          ...resumeProviderSession,
          transcriptPath: `/${actual}/projects/x/live.jsonl`
        },
        payload: { agentType: 'claude', mainAgent: { state: 'done', outcome: 'success' } }
      } as unknown as EnrichedAgentHookEventPayload
      hooks.applyLive('claude', {}, row, { event: row })
    }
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
  const rate = (props: Record<string, unknown>, priority?: 'kept-mismatch') =>
    telemetryEventSampleRate(
      'existing_session_started',
      props,
      Date.now(),
      () => settings.telemetry,
      priority
    )
  for (const [, event] of capture.mock.calls) {
    expect(rate(event)).toBe(0.05)
  }
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockReturnValue(true)
  settings.activeClaudeManagedAccountIdsByRuntime!.hostPick = { id: 'b', by: 'person', keep: true }
  for (const ran_on of ['unknown', 'not_started', 'own']) {
    expect(rate({ wanted: 'own', ran_on })).toBe(0.05)
  }
  vi.useFakeTimers()
  run('b')
  run('c')
  expect(capture).toHaveBeenCalledTimes(6)
  expect(rate(capture.mock.calls[5][1], capture.mock.calls[5][2])).toBe(1)
  vi.advanceTimersByTime(86_400_000)
  run('c')
  expect(capture).toHaveBeenCalledTimes(7)
  expect(rate(capture.mock.calls[6][1], capture.mock.calls[6][2])).toBe(1)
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
  runningAccount('private', 1, async () => ({ reason: 'old_cli' }))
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
    expect(await measureClaudeAccount(launch, facts)).toEqual({})
    writeFileSync(
      claudeStateFile(launch.claudeConfigDir),
      JSON.stringify({
        oauthAccount: { emailAddress: email, accountUuid: 'default', organizationUuid: 'org' }
      })
    )
    expect(await measureClaudeAccount(launch, facts)).toEqual({ actual: null })
    settings.claudeManagedAccounts![2].claudeUser = { id: 'child-c', organizationUuid: 'org' }
    const actual = await measureClaudeAccount(launch, {
      ...facts,
      initialization: { account: { email, accountUuid: 'child-c', organizationUuid: 'org' } }
    })
    expect(actual).toEqual({ actual: 'c' })
    const observation = chatStart({
      ...record,
      launchedAccount: { route: 'system', fence: 1, accountHome: record.accountHome }
    })
    runningAccount(record.sessionId, 1, async () => actual)
    await new Promise((resolve) => setImmediate(resolve))
    observation?.finish('completed')
    expect(capture.mock.calls[0]?.[1]).toMatchObject({ wanted: 'own', ran_on: 'other' })
    expect(
      await measureClaudeAccount(launch, {
        ...facts,
        initialization: { claude_code_version: '2.1.337' }
      })
    ).toEqual({ reason: 'account_unreported' })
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
        initialization: { ...facts.initialization, claude_code_version: '2.1.68' }
      })
    ).toEqual({ reason: 'old_cli' })
  } finally {
    accounts.uninstall()
    rmSync(root, { recursive: true, force: true })
  }
})

it('needs a workspace identity from the live usage reply even if the user is known', async () => {
  settings.codexManagedAccounts = ['a', 'b'].map((id) => ({
    id,
    providerAccountId: id,
    email: 'same@example.test',
    managedHomePath: `/${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  const chat = agentSessionRecordFixture({
    sessionId: 'codex-chat',
    provider: 'codex',
    providerHandleChain: [
      { ...record.providerHandleChain[0], handle: codexProviderHandle('thread') }
    ],
    accountHome: { variable: 'CODEX_HOME', path: '/a' }
  })
  for (const accountId of ['b', undefined]) {
    const observation = chatStart(chat)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: live usage needs only the connection, home and fence.
    const live = {
      codexHome: '/a',
      fence: chat.lease.runtimeFence,
      connection: {
        closed: false,
        request: async (method: string) =>
          method === 'account/read'
            ? {
                userId: 'known',
                account: { type: 'chatgpt', email: 'same@example.test', accountId }
              }
            : {}
      }
    } as unknown as CodexSession
    const read = readCodexSessionAccountUsage(new Map([[chat.sessionId, live]]), () => undefined)
    await read(chat, new AbortController().signal)
    await new Promise((resolve) => setImmediate(resolve))
    expect(observation?.actual).toBe(accountId)
    observation?.finish()
  }
})

it('samples 40 shadow mismatches without writing a single daily mark', () => {
  vi.spyOn(routes, 'manualAccountMovesEnabled').mockReturnValue(false)
  const write = vi.spyOn(client.sessionStartStore()!, 'updateSettings')
  for (let index = 0; index < 40; index++) {
    if (index === 20) {
      settings.activeClaudeManagedAccountIdsByRuntime!.hostPick = {
        id: 'b',
        by: 'person',
        keep: true
      }
    }
    const start = chatStart({ ...record, sessionId: String(index) })!
    start.actual = 'b'
    start.finish('completed')
  }
  expect(write).not.toHaveBeenCalled()
  expect(capture.mock.calls).toHaveLength(40)
  for (const [name, props, priority] of capture.mock.calls) {
    expect(props).toMatchObject({ wanted: 'own', ran_on: 'current' })
    expect(telemetryEventSampleRate(name, props, 0, () => settings.telemetry, priority)).toBe(0.05)
  }
})
it('samples a version refusal before Claude can answer initialize', () => {
  startRefused(
    chatStart(record),
    AgentCliInstallationError.tooOld('claude', { version: '1.0.0', minimumVersion: '2.1.69' })
  )
  const [name, props, priority] = capture.mock.calls[0]
  expect(props).toMatchObject({ ran_on: 'not_started', reason: 'old_cli', first_turn: 'refused' })
  expect(telemetryEventSampleRate(name, props, 0, () => settings.telemetry, priority)).toBe(0.05)
})
