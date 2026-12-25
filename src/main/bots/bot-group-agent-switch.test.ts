import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { expect, it, onTestFinished } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { agentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { room, setup } from './bot-group-recovery.test-fixture'
import { botLocation, createBotHarness } from './bot-home-wiring.test-fixture'
import { assertBotGroupQueuedMessageAllowed } from './bot-group-runtime'
import { syncBotLaunchOptions } from './bot-launch-sync'
import { makeTestBot } from './bot.test-fixture'

const SEAT = 'bot-group-member-scout'
const HOMES = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
  codex: { variable: 'CODEX_HOME', path: '/private-fixture/codex' }
} as const

/** Scout sits in a room on a real session host, with a scripted agent behind it. */
async function switchRoom() {
  const tempDirs: string[] = []
  onTestFinished(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  })
  let groups: ReturnType<typeof setup>['groups'] | undefined
  const scout = makeTestBot({
    id: 'scout',
    name: 'Scout',
    agent: 'claude',
    launch: { model: 'claude-sonnet-4-6' },
    folderWorkspaceId: 'home-scout',
    chatSessionId: 'scout-home',
    chatAgent: 'claude'
  })
  const env = await createBotHarness(
    scout,
    tempDirs,
    (id) => groups?.store.memberOf(id)?.member.botId
  )
  const signedOut = new Set<string>()
  const rig: QueuedMessageTestRig = await createQueuedMessageTestRig({
    sessionId: SEAT,
    agent: 'claude',
    restartable: true,
    location: botLocation(scout.folderWorkspaceId),
    attach: { options: { model: 'claude-sonnet-4-6' } },
    hostDeps: {
      assertQueuedMessageAllowed: (session, id) =>
        assertBotGroupQueuedMessageAllowed(groups!.runtime, session, id),
      resolveSwitchAccountHome: async (agent) => {
        if (signedOut.has(agent)) {
          throw agentSessionRefusalError('agent_session_operation_invalid', {
            reason: 'notSignedIn'
          })
        }
        return agent === 'codex' ? HOMES.codex : HOMES.claude
      },
      onProviderSwitched: env.wiring.onProviderSwitched,
      resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection,
      configuredPermissionMode: env.wiring.configuredPermissionMode
    }
  })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const made = setup({
    bots: { assertEnabled() {}, enabled: () => true, list: () => [env.bot()] },
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ getSettings: () => ({}) }),
    listAutomationsForScope: () => ({ automations: [] }),
    listAutomationRunsByAutomation: () => new Map()
  })
  groups = made.groups
  const group: BotGroup = { ...room(), members: [{ botId: 'scout', sessionId: SEAT }] }
  made.store.put(group)
  const ran: string[] = []
  const dispatch = rig.dispatch.getMockImplementation()!
  rig.dispatch.mockImplementation(async (input) => {
    const record = rig.store.getRecord(input.sessionId)!
    ran.push(`${record.provider}:${record.options?.model}`)
    return dispatch(input)
  })
  const save = async (updates: Pick<Bot, 'agent' | 'launch'>) => {
    const previous = env.bot()
    const saved = await env.bots.update('scout', updates)
    await syncBotLaunchOptions(made.groups.runtime, 'scout', saved, previous, {
      at: 1,
      via: 'settings'
    })
  }
  const post = (text: string) =>
    made.groups.send({
      groupId: group.id,
      messageId: randomUUID(),
      text,
      revision: made.store.get(group.id).revision
    })
  const settle = async (index: number) => {
    await eventually(() => expect(ran.length).toBeGreaterThan(index))
    await rig.settleAccepted(rig.dispatch.mock.calls[index]![0].clientMessageId, `turn-${index}`)
  }
  return { ...made, env, group, rig, ran, save, post, settle, signedOut }
}

const codex = { agent: 'codex', launch: { model: 'gpt-5.4' } } as const
const claude = { agent: 'claude', launch: { model: 'claude-opus-4-6' } } as const

it('moves a room to the saved agent once its running turn ends, queued posts too, and back', async () => {
  const { env, rig, ran, save, post, settle } = await switchRoom()
  await post('Read the plan.')
  await eventually(() => expect(ran).toHaveLength(1))
  await post('Queued before the switch.')
  await save(codex)
  await post('Posted after the switch.')
  expect(rig.store.getRecord(SEAT)?.provider).toBe('claude')
  await settle(0)
  await settle(1)
  await settle(2)
  expect(ran).toEqual(['claude:claude-sonnet-4-6', 'codex:gpt-5.4', 'codex:gpt-5.4'])
  // The new agent is handed what was said before it joined.
  const handed = JSON.stringify(rig.dispatch.mock.calls[1]![0])
  expect(handed).toContain('Read the plan.')
  expect(handed).toContain('Queued before the switch.')
  expect(env.bot()).toMatchObject({ chatSessionId: 'scout-home', chatAgent: 'claude' })

  await save(claude)
  await post('Back again.')
  await settle(3)
  expect(ran[3]).toBe('claude:claude-opus-4-6')
})

it('moves a room that was already stuck on the old agent, with no new save', async () => {
  const { env, ran, post, settle } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  await env.bots.update('scout', codex)
  await post('Carry on.')
  await settle(1)
  expect(ran).toEqual(['claude:claude-sonnet-4-6', 'codex:gpt-5.4'])
})

it('says why a post did not run while the saved agent is signed out, and runs once it is back', async () => {
  const { rig, ran, save, post, settle, signedOut } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  signedOut.add('codex')
  await save(codex)
  const refused = await post('Carry on.')
  await eventually(async () =>
    expect(await rig.journal().reads.submission(refused.turns[0]!.operationId)).toMatchObject({
      dispatchState: 'rejected'
    })
  )
  expect(ran).toHaveLength(1)
  signedOut.clear()
  await post('Again.')
  await settle(1)
  expect(ran[1]).toBe('codex:gpt-5.4')
})

it('leaves the session of a removed assistant on its old agent', async () => {
  const { env, group, store, rig, ran, save, post } = await switchRoom()
  await post('Read the plan.')
  await eventually(() => expect(ran).toHaveLength(1))
  await post('Queued before the switch.')
  store.put({ ...group, members: [] })
  await save(codex)
  await rig.settleAccepted(rig.dispatch.mock.calls[0]![0].clientMessageId, 'turn-0')
  await eventually(async () => expect(await rig.journal().queuedMessages.list()).toEqual([]))
  expect(ran).toHaveLength(1)
  const record = rig.store.getRecord(SEAT)!
  expect(record.provider).toBe('claude')
  expect(env.wiring.resolveDefaultTargetSelection(record)).toBeUndefined()
})

it('runs posts on the saved agent after the old one reached its usage limit', async () => {
  const { rig, ran, save, post, settle } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  await appendUsageLimitedTurn(rig.journal(), {
    fence: rig.store.getRecord(SEAT)!.lease.runtimeFence,
    resetsAt: null
  })
  await save(codex)
  await post('Carry on.')
  await settle(1)
  expect(ran[1]).toBe('codex:gpt-5.4')
})
