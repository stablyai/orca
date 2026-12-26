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
  vi.spyOn(client, 'sessionStartSettings').mockReturnValue(settings)
  vi.spyOn(client, 'isTelemetryEnabled').mockReturnValue(true)
  vi.spyOn(client, 'track').mockImplementation(capture)
  vi.spyOn(Math, 'random').mockReturnValue(0.99)
})
afterEach(() => {
  vi.restoreAllMocks()
  capture.mockClear()
})

it('uses the child reply, fences old turns, and publishes only closed labels once', async () => {
  chatStart(record)
  runningAccount('private', 1, async () => ({ account: { email: 'b@example.test' } }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only published root item bodies are read.
  const commit = {
    publication: { items: [{ body: { kind: 'turn', state: 'done', outcome: 'success' } }] }
  } as unknown as Parameters<typeof chatTurn>[2]
  chatTurn('private', 0, commit)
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
  run('b')
  expect(capture).not.toHaveBeenCalled()
  run('a')
  expect(capture.mock.calls[0]?.[1]).toMatchObject({
    surface: 'terminal',
    wanted: 'current',
    ran_on: 'own'
  })
  run('c')
  expect(capture.mock.calls[1]?.[1]).toMatchObject({ wanted: 'current', ran_on: 'other' })
  vi.spyOn(Math, 'random').mockReturnValue(0.01)
  for (const owner of ['a', 'b', 'unknown']) {
    run('b', owner)
    expect(capture.mock.calls.at(-1)?.[1]).toMatchObject({ wanted: 'current', ran_on: 'current' })
  }
  expect(capture).toHaveBeenCalledTimes(5)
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
