import { completeContinue } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import * as telemetry from '../../../telemetry/client'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { isLaunchAccountFenced } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { verifyClaudeTargetAuth } from '../../../claude/structured/launch/claude-structured-acquisition-launch'
import {
  claudeChatAccount,
  claudeChatSidecar
} from '../../../claude/structured/launch/claude-chat-account'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import * as moves from '../../../providers/accounts/manual-account-moves'
import * as routes from './structured-agent-account-route'

import { writeFileSync } from 'node:fs'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import {
  setSelectedClaudeAccountIdForTarget,
  removeClaudeAccountIdFromSelection
} from '../../../claude-accounts/selection/runtime-selection'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as id
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

import { reconcileAccountMove } from '../records/agent-session-account-move'
import { commitAgentSessionProviderSwitch } from '../records/agent-session-record-provider-switch'
import { expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
const route = routes.structuredAgentAccountRoute

const record = agentSessionRecordFixture({
  sessionId: 'chat',
  launchedAccount: {
    route: 'managed',
    accountId: 'a',
    fence: 1,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/a' }
  }
})
const facts = {
  executionHostId: 'local',
  provider: 'claude',
  hostCredentials: true,
  live: false,
  selectedId: 'b',
  autoSwitch: false,
  hostPick: { id: 'b', by: 'person', keep: true },
  availability: new Map<string | null, 'available' | 'unavailable' | 'removed'>([
    ['a', 'available'],
    ['b', 'available'],
    [null, 'available']
  ])
} as const

it('never sends a moved chat back when the account it was moved to is gone or unknown', () => {
  const moved = { ...record, pendingAccountMove: { accountId: null, launchFence: 1 } }
  const availability = new Map(facts.availability)
  const input = { ...facts, availability }
  expect(route(moved, input)).toEqual({ kind: 'account', accountId: null })
  availability.delete(null)
  expect(route(moved, input)).toMatchObject({ kind: 'unavailable', reason: 'cannot_check' })
  availability.set(null, 'removed')
  expect(route(moved, input)).toMatchObject({ kind: 'unavailable', reason: 'removed' })
  availability.set('c', 'removed')
  const lost = { ...record, pendingAccountMove: { accountId: 'c', launchFence: 1 } }
  expect(route(lost, input)).toEqual({ kind: 'unavailable', accountId: 'c', reason: 'removed' })
  expect(route(moved, { ...input, attempt: { accountId: 'missing' } })).toMatchObject({
    kind: 'unavailable'
  })
  expect(moved.pendingAccountMove).toEqual({ accountId: null, launchFence: 1 })
})

it('preserves a move on the same proof and drops it with a provider change', () => {
  const pendingAccountMove = { accountId: 'b', launchFence: 1 }
  const assigned = { ...record, pendingAccountMove }
  expect(reconcileAccountMove(assigned, { ...assigned }, 'fresh').pendingAccountMove).toEqual(
    pendingAccountMove
  )
  const switched = commitAgentSessionProviderSwitch(assigned, {
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/other' },
    now: 1
  })
  expect(switched.pendingAccountMove).toBeUndefined()
  expect(switched.launchedAccount).toBeUndefined()
})

it('only a matching manual Keep can override the selection for a proven Claude chat', () => {
  for (const hostPick of [
    undefined,
    { id: 'b', by: 'automatic' },
    { id: 'a', by: 'person', keep: true },
    { id: 'b', by: 'person' }
  ] as const) {
    expect(route(record, { ...facts, hostPick })).toEqual({ kind: 'existing' })
  }
  expect(route(record, { ...facts, autoSwitch: true })).toEqual({ kind: 'account', accountId: 'a' })
  expect(route({ ...record, launchedAccount: undefined }, facts)).toEqual({ kind: 'existing' })
  expect(route(record, { ...facts, hostCredentials: false })).toEqual({ kind: 'existing' })
  expect(
    route({ ...record, location: { ...record.location, wslDistro: 'Ubuntu' } }, facts)
  ).toEqual({ kind: 'existing' })
  expect(route(record, { ...facts, availability: new Map([['a', 'unavailable']]) })).toMatchObject({
    reason: 'signed_out'
  })
})

it.each([false, true])(
  'preserves queued messages and routes a reopened Claude chat with Keep enabled=%s',
  async (on) => {
    const enabled = on
      ? vi
          .spyOn(moves, 'manualAccountMovesEnabled')
          .mockImplementation((provider) => provider === 'claude')
      : undefined
    const capture = vi.spyOn(telemetry, 'track').mockReturnValue(true)
    const consent = vi.spyOn(telemetry, 'isTelemetryEnabled').mockReturnValue(true)
    const store = vi.spyOn(telemetry, 'sessionStartStore').mockReturnValue({
      getSettings: () => ({ ...getDefaultSettings('/test'), ...accounts.settings }),
      updateSettings: () => getDefaultSettings('/test')
    })
    const routing = createClaudeAccountRouting()
    let accounts!: ReturnType<typeof routing.install>
    let host!: StructuredAgentSessionHost
    let duringStart: (() => void) | undefined
    try {
      const rig = await createQueuedMessageTestRig({
        agent: 'claude',
        restartable: true,
        beforeAttach: (initial, root) => {
          host = initial
          accounts = routing.install(root, () => host.deps.store)
          for (const [account, home] of [
            ['a', accounts.homeA],
            ['b', accounts.homeB]
          ] as const) {
            writeFileSync(
              claudeStateFile(home.path),
              JSON.stringify({ oauthAccount: { emailAddress: `${account}@example.test` } })
            )
          }
        },
        wrapAdapter: (adapter) => ({
          ...adapter,
          acquire: async (request) => {
            const change = duringStart
            duringStart = undefined
            change?.()
            const launch = await accounts.launch(request)
            const acquired = await adapter.acquire(request)
            const recipe = launch.accountRecipe!
            return {
              ...acquired,
              launchAccount: {
                kind: 'fresh',
                route: recipe.route,
                accountHome: launch.accountHome,
                accountAcquisition: { recipe, generation: acquired.acquisitionGeneration }
              }
            }
          }
        })
      })
      try {
        const sleep = async () => {
          await eventually(() =>
            expect(rig.host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
          )
          await rig.host.serialize(id, () =>
            rig.host
              .collaboratorsForTests()
              .lifetime.stopAgent(id, { cause: 'evict', resting: true })
          )
        }
        const fence = () => rig.store.requireWritableRecord(id).lease.runtimeFence
        const send = async () =>
          rig.settleAccepted(await rig.workingSend({ fence: fence() }), String(fence()))
        const pick = (by: 'person' | 'automatic') => {
          accounts.settings.activeClaudeManagedAccountIdsByRuntime =
            setSelectedClaudeAccountIdForTarget({ host: 'a', wsl: {} }, 'b', undefined, by)
        }
        if (on) {
          pick('person')
          const original = fence()
          await send()
          expect(fence()).toBe(original)
          expect(accounts.launches).toEqual([accounts.homeA.path])
        }
        await sleep()
        pick('person')
        if (!on) {
          expect(
            accounts.settings.activeClaudeManagedAccountIdsByRuntime?.hostPick?.keep
          ).toBeUndefined()
          accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
            host: 'b',
            wsl: {},
            hostPick: facts.hostPick
          }
          accounts.removeAccount('a')
        }
        const kept = rig.store.requireWritableRecord(id)
        const sidecar = await claudeChatSidecar(kept, {})
        expect(sidecar?.env.CLAUDE_CONFIG_DIR).toBe(on ? accounts.homeA.path : undefined)
        if (on) {
          const pending = claudeChatAccount(kept)!
          pick('automatic')
          await expect(
            verifyClaudeTargetAuth(
              {
                initializationResult: async () => ({
                  commands: [],
                  output_style: 'default',
                  available_output_styles: [],
                  models: [],
                  account: {}
                }),
                getSettings: async () => ({})
              },
              { seen: () => null },
              undefined,
              { resumeAccount: pending }
            )
          ).rejects.toSatisfy(isLaunchAccountFenced)
          expect(claudeChatAccount(kept)).toBeUndefined()
          pick('person')
          const removed = removeClaudeAccountIdFromSelection(
            accounts.settings.activeClaudeManagedAccountIdsByRuntime!,
            'b'
          )
          expect(removed.hostPick).toEqual({ id: null, by: 'person', keep: true })
          accounts.select(null)
          accounts.settings.activeClaudeManagedAccountIdsByRuntime = removed
          expect(claudeChatAccount(kept)?.accountId).toBe('a')
          duringStart = () => pick('person')
        }
        const messageId = await rig.workingSend({ fence: fence() })
        await completeContinue(
          { current: rig, journal: rig.journal(), fence },
          messageId,
          HOST_TEST_NOW
        )
        await sleep()
        const events = capture.mock.calls.filter(([name]) => name === 'existing_session_started')
        expect(events).toEqual(
          on
            ? [
                [
                  'existing_session_started',
                  expect.objectContaining({
                    provider: 'claude',
                    surface: 'chat',
                    first_turn: 'completed'
                  })
                ]
              ]
            : []
        )
        await rig.crashRestartHostFromDisk()
        host = rig.host
        await send()
        if (!on) {
          expect(accounts.launches).toEqual([
            accounts.homeA.path,
            accounts.homeB.path,
            accounts.homeB.path
          ])
          return
        }
        expect(accounts.launches).toEqual([
          accounts.homeA.path,
          accounts.homeA.path,
          accounts.homeA.path
        ])
        await sleep()
        const saved = accounts.savedAccount('a')!
        saved.signedOutAt = 1
        const refused = async (reason: string) => {
          await expect(claudeChatSidecar(rig.store.requireWritableRecord(id), {})).rejects.toThrow()
          const count = accounts.launches.length
          const { id: message, result } = rig.send('waiting', undefined, { fence: fence() })
          await result
          await eventually(async () =>
            expect((await rig.submission(message))?.rejection).toMatchObject({
              kind: 'launchPreparationFailed',
              keptAccount: reason
            })
          )
          expect(accounts.launches).toHaveLength(count)
          expect(await rig.drafts()).toEqual([{ messageId: message, state: 'returned' }])
          return message
        }
        const retry = async (message: string, count: number) => {
          await rig.sendNow(message)
          await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(count))
          await rig.settleAccepted(
            rig.dispatch.mock.calls.at(-1)![0].clientMessageId,
            String(count)
          )
          expect(await rig.drafts()).toEqual([])
        }
        const waiting = await refused('signed_out')
        expect(
          capture.mock.calls.findLast(([name]) => name === 'existing_session_started')?.[1]
        ).toMatchObject({
          ran_on: 'not_started',
          first_turn: 'refused',
          reason: 'signed_out'
        })
        delete saved.signedOutAt
        await retry(waiting, 4)
        expect(accounts.launches.at(-1)).toBe(accounts.homeA.path)
        await sleep()
        accounts.removeAccount('a')
        const removed = await refused('removed')
        pick('automatic')
        await retry(removed, 5)
        expect(accounts.launches.at(-1)).toBe(accounts.homeB.path)
        await sleep()
        pick('person')
        accounts.savedAccount('b')!.signedOutAt = 1
        expect(await claudeChatSidecar(rig.store.requireWritableRecord(id), {})).toBeUndefined()
        await send()
        expect(accounts.launches.at(-1)).toBe(accounts.homeB.path)
      } finally {
        await rig.dispose()
      }
    } finally {
      store.mockRestore()
      consent.mockRestore()
      capture.mockRestore()
      accounts?.uninstall()
      enabled?.mockRestore()
    }
  }
)
