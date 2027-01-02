import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createAgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { structuredWorkerOwesWork } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { room, setup } from './bot-group-recovery.test-fixture'
import { botLocation, createBotHarness } from '../workspaces/bot-home-wiring.test-fixture'
import { deliverTurn } from './bot-group-delivery'
import { assertBotGroupQueuedMessageAllowed } from './bot-group-runtime'
import { syncBotLaunchOptions } from '../chats/bot-launch-sync'
import { botSessionHooks } from '../turns/bot-turn-ended'
import { makeTestBot } from '../core/bot.test-fixture'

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
  let hooks: ReturnType<typeof botSessionHooks> | undefined
  const rig: QueuedMessageTestRig = await createQueuedMessageTestRig({
    sessionId: SEAT,
    agent: 'claude',
    restartable: true,
    location: botLocation(scout.folderWorkspaceId),
    attach: { options: { model: 'claude-sonnet-4-6' } },
    wrapAdapter: (scripted) => ({ ...scripted, steeringMode: () => 'inject' }),
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    onRequestFailure: (failure) => hooks!.requestFailed(failure),
    hostDeps: {
      hasOpenDispatch: (record) =>
        structuredWorkerOwesWork(groups!.runtime.parts.orchestration.getOrchestrationDb(), record),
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
  const power = { on: true }
  const made = setup({
    bots: {
      records: Object.assign(env.bots, {
        departures: NO_MOVING_BOTS,
        assertEnabled() {},
        enabled: () => power.on
      })
    },
    parts: {
      host: { requireStore: () => ({ getSettings: () => ({}) }) },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} }
    }
  })
  groups = made.groups
  hooks = botSessionHooks(made.groups.runtime)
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
    const how = { at: 1, via: 'settings' } as const
    await syncBotLaunchOptions(made.groups.runtime, 'scout', saved, previous, how)
  }
  const post = (text: string, followUps: 'steer' | 'queue' = 'steer') =>
    made.groups.send({
      followUps,
      groupId: group.id,
      messageId: randomUUID(),
      text,
      revision: made.store.get(group.id).revision
    })
  /** Until a post waits in the queue and its own look at it is over: posting returns before either. */
  const queued = async () => {
    await eventually(async () => expect(await rig.journal().queuedMessages.list()).toHaveLength(1))
    await rig.host.queued.refresh.andDeliver(SEAT)
  }
  /** A worker's mail, as the room records and delivers it. */
  const mail = async (text: string) => {
    const sent = rig.send(text, 'queue-if-active', {
      internal: true,
      from: {
        kind: 'agent',
        senders: [],
        orchestration: { message: 'mail-notice', mailbox: 'w', dispatchId: null, messages: [] }
      }
    })
    const operationId = sent.id
    const member = { botId: 'scout', sessionId: SEAT, botName: 'Scout', avatar: null }
    made.store.append(
      {
        id: `mail:${operationId}`,
        groupId: group.id,
        author: { kind: 'bot', id: 'scout', name: 'Scout' },
        text: '',
        createdAt: 1,
        turns: [{ ...member, agent: 'claude', operationId, mailbox: true }]
      },
      new Map([[operationId, text]])
    )
    expect(await sent.result).toMatchObject({ ok: true })
  }
  const settle = async (index: number) => {
    await eventually(() => expect(ran.length).toBeGreaterThan(index))
    await rig.settleAccepted(rig.dispatch.mock.calls[index]![0].clientMessageId, `turn-${index}`)
  }
  /** The turn a dispatched post opened, as the agent reports it. */
  const report = async (index: number, state: 'running' | 'success') => {
    await eventually(() => expect(ran.length).toBeGreaterThan(index))
    const { clientMessageId } = rig.dispatch.mock.calls[index]![0]
    rig.providerEvents().appendItem(
      { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: `work-${index}` },
      {
        kind: 'turn',
        turnId: `work-${index}`,
        ...(state === 'running' ? { state } : { state: 'completed', outcome: state }),
        userItemId: agentJournalSubmissionKey(clientMessageId)
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig.providerEvents().publish()
    await rig.host.flushStreamedEvents(SEAT)
    if (state === 'running') {
      await rig.settleAccepted(clientMessageId, `turn-${index}`)
    }
  }
  const reachLimit = () =>
    appendUsageLimitedTurn(rig.journal(), {
      fence: rig.store.getRecord(SEAT)!.lease.runtimeFence,
      resetsAt: HOST_TEST_NOW + 3_600_000
    })
  const said = (index: number) => JSON.stringify(rig.dispatch.mock.calls[index]![0].body)
  return {
    ...made,
    power,
    queued,
    env,
    group,
    rig,
    ran,
    save,
    post,
    mail,
    settle,
    report,
    reachLimit,
    said,
    signedOut
  }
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

it('keeps a superseded model edit when the next save changes only effort', async () => {
  const { env, groups, rig, save, post, settle } = await switchRoom()
  await save(codex)
  await post('Read the plan.')
  await settle(0)
  const model = await env.bots.update('scout', { launch: { model: 'gpt-5.3-codex' } })
  const effort = await env.bots.update('scout', {
    launch: { model: 'gpt-5.3-codex', options: { effort: 'high' } }
  })
  expect(await syncBotLaunchOptions(groups.runtime, 'scout', effort, model)).toBe('synced')
  expect(await syncBotLaunchOptions(groups.runtime, 'scout', model, codex)).toBe('superseded')
  expect(rig.store.getRecord(SEAT)?.options).toMatchObject({
    model: 'gpt-5.3-codex',
    effort: 'high'
  })
})

it('lets a later room edit run after a stalled catalog stamp on clear', async () => {
  const { env, groups, rig, save, post, settle } = await switchRoom()
  await save(codex)
  await post('Read the plan.')
  await settle(0)
  const stamping = Promise.withResolvers<void>()
  const stalled = async () => {
    stamping.resolve()
    return Promise.withResolvers<never>().promise
  }
  const catalog = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getRecord: (id) => rig.store.getRecord(id) ?? undefined,
    getConversation: (id) => rig.store.getConversation(id) ?? undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => HOMES.codex,
    probes: { codex: Object.assign(stalled, { resolve: stalled }) }
  })
  rig.host.deps.modelCatalog = catalog
  onTestFinished(() => catalog.stop())
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const unpinned = await env.bots.update('scout', { launch: null })
    const clear = syncBotLaunchOptions(groups.runtime, 'scout', unpinned, codex)
    await stamping.promise
    const pinned = await env.bots.update('scout', { launch: { model: 'gpt-5.3-codex' } })
    const pin = syncBotLaunchOptions(groups.runtime, 'scout', pinned, unpinned)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await clear).toBe('superseded')
    expect(await pin).toBe('synced')
    expect(rig.store.getRecord(SEAT)?.options?.model).toBe('gpt-5.3-codex')
  } finally {
    vi.useRealTimers()
  }
})

it('moves a room that was already stuck on the old agent, with no new save', async () => {
  const { env, rig, ran, post, settle } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  await env.bots.update('scout', codex)
  await post('Carry on.')
  await settle(1)
  expect(ran).toEqual(['claude:claude-sonnet-4-6', 'codex:gpt-5.4'])
  expect(rig.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('gpt-5.4')
})

it.each(['idle', 'working'])(
  'says why a post did not run, and keeps nothing of it (%s)',
  async (when) => {
    const { store, rig, ran, save, post, settle, report, signedOut } = await switchRoom()
    await post('Read the plan.')
    await (when === 'idle' ? settle(0) : report(0, 'running'))
    signedOut.add('codex')
    await save(codex)
    const refused = await post('Carry on.')
    if (when === 'working') {
      await report(0, 'success')
    }
    await eventually(async () => {
      expect(store.message(refused.id)!.turns[0]!.error).toContain('sign')
      expect(await rig.journal().queuedMessages.list()).toEqual([])
      expect(await rig.journal().queuedMessages.returned()).toEqual([])
    })
    expect(ran).toHaveLength(1)
    signedOut.clear()
    await post('Again.')
    await settle(1)
    expect(ran[1]).toBe('codex:gpt-5.4')
  }
)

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

it.each(['a new save', 'an earlier save'])(
  'leaves an agent waiting for its usage limit to reset, with the posts it held (%s)',
  async (saved) => {
    const { env, ran, save, post, queued, settle, reachLimit, said } = await switchRoom()
    await post('Read the plan.')
    await settle(0)
    await reachLimit()
    await post('Held before the switch.')
    await queued()
    expect(ran).toHaveLength(1)
    if (saved === 'a new save') {
      await save(codex)
      await settle(1)
      await post('Carry on.')
    } else {
      await env.bots.update('scout', codex)
      await post('Carry on.')
      await settle(1)
    }
    await settle(2)
    expect(ran.slice(1)).toEqual(['codex:gpt-5.4', 'codex:gpt-5.4'])
    expect(said(1)).toContain('Held before the switch.')
    expect(said(2)).toContain('Carry on.')
  }
)

it('moves usage-limit-held and incoming orchestration mail to the saved agent', async () => {
  const { env, ran, save, post, mail, queued, settle, reachLimit, said } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  await reachLimit()
  await mail('Peer asks before the switch.')
  await queued()
  expect(ran).toHaveLength(1)
  await save(codex)
  await settle(1)
  expect(ran[1]).toBe('codex:gpt-5.4')
  expect(said(1)).toContain('Peer asks before the switch.')

  // Incoming mail on a room already saved on another agent also leaves the old agent's limit.
  await reachLimit()
  await env.bots.update('scout', claude)
  await mail('Peer asks after the switch.')
  await settle(2)
  expect(ran[2]).toBe('claude:claude-opus-4-6')
  expect(said(2)).toContain('Peer asks after the switch.')
})

it('keeps usage-limit-held orchestration mail waiting while the old agent still owes work', async () => {
  const { rig, ran, save, post, mail, queued, settle, reachLimit, said } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  await reachLimit()
  const handle = { idKind: 'task_id', id: 'limit-helper' } as const
  const child = { handle, kind: 'agent', residency: 'background', state: 'working' } as const
  rig.host.publishChildWorkEvidence(SEAT, [
    { type: 'live', observedAt: HOST_TEST_NOW, child: { ...child, stoppable: true } }
  ])
  await mail('Peer asks while child runs.')
  await queued()
  await save(codex)
  await rig.host.serialize(SEAT, async () => {})
  expect(ran).toHaveLength(1)
  rig.host.publishChildWorkEvidence(SEAT, [
    { type: 'ended', observedAt: HOST_TEST_NOW, handle, outcome: 'succeeded' }
  ])
  await settle(1)
  expect(ran).toEqual(['claude:claude-sonnet-4-6', 'codex:gpt-5.4'])
  expect(said(1)).toContain('Peer asks while child runs.')
})

it.each(['paused', 'switched off'])(
  'keeps a held post for later when the agent changes while the assistant is %s',
  async (off) => {
    const { env, power, rig, ran, save, post, queued, settle, reachLimit, said } =
      await switchRoom()
    const turnOn = async (on: boolean) => {
      if (off === 'paused') {
        await env.bots.update('scout', { paused: !on })
      } else {
        power.on = on
      }
    }
    await post('Read the plan.')
    await settle(0)
    await reachLimit()
    await post('Held before the switch.')
    await queued()
    await turnOn(false)
    await save(codex)
    // A queue woken by the save would have looked by now.
    await rig.host.serialize(SEAT, async () => {})
    await turnOn(true)
    await post('Carry on.')
    await settle(1)
    await settle(2)
    expect(ran.slice(1)).toEqual(['codex:gpt-5.4', 'codex:gpt-5.4'])
    expect(said(1)).toContain('Held before the switch.')
  }
)

it('keeps a post after the switch out of the old agent’s running turn', async () => {
  const { rig, ran, save, post, settle, report, said } = await switchRoom()
  await post('Read the plan.')
  await report(0, 'running')
  await save(codex)
  await post('Now you.')
  await eventually(async () => {
    const cards = await rig.journal().queuedMessages.list()
    expect(cards.length + ran.length).toBe(2)
  })
  await report(0, 'success')
  await settle(1)
  expect(ran).toEqual(['claude:claude-sonnet-4-6', 'codex:gpt-5.4'])
  expect(said(1)).toContain('Now you.')
})

it('runs another assistant’s queued mention on the saved agent', async () => {
  const { rig, groups, group, store, ran, save, post, settle, report } = await switchRoom()
  await post('Read the plan.')
  await report(0, 'running')
  await save(codex)
  const turn = { botId: 'scout', sessionId: SEAT, botName: 'Scout', avatar: null }
  const operationId = mintAgentSessionOperationId(HOST_TEST_NOW)
  const mention = store.append(
    {
      id: 'handoff:atlas:scout',
      groupId: group.id,
      author: { kind: 'bot', id: 'atlas', name: 'Atlas' },
      requester: { id: 'atlas', name: 'Atlas' },
      mentioned: true,
      text: 'Atlas asked Scout',
      createdAt: 1,
      turns: [{ ...turn, agent: 'claude', operationId }]
    },
    new Map([[operationId, 'Atlas asked Scout to check the logs.']])
  )
  void deliverTurn(groups, mention, mention.turns[0]!)
  await eventually(async () => expect(await rig.journal().queuedMessages.list()).toHaveLength(1))
  await report(0, 'success')
  await settle(1)
  expect(ran[1]).toBe('codex:gpt-5.4')
})

it('names both models and the time on the switch line', async () => {
  const { rig, save, post, settle } = await switchRoom()
  await post('Read the plan.')
  await settle(0)
  await save(codex)
  await post('Carry on.')
  await settle(1)
  const { providerSwitchDivider } = rig.store.getRecord(SEAT)!
  expect(providerSwitchDivider).toMatchObject({
    fromAgent: 'claude',
    toAgent: 'codex',
    fromModel: 'claude-sonnet-4-6',
    toModel: 'gpt-5.4',
    changedBy: { at: HOST_TEST_NOW, via: 'settings' }
  })
})

it.each(['idle', 'working'])(
  'keeps a post waiting while the old agent owes work, and still gives it its worker’s mail (%s)',
  async (when) => {
    const { rig, ran, save, post, mail, settle, report, said } = await switchRoom()
    await post('Read the plan.')
    await (when === 'idle' ? settle(0) : report(0, 'running'))
    const handle = { idKind: 'task_id', id: 'helper' } as const
    const child = { handle, kind: 'agent', residency: 'background', state: 'working' } as const
    rig.host.publishChildWorkEvidence(SEAT, [
      { type: 'live', observedAt: HOST_TEST_NOW, child: { ...child, stoppable: true } }
    ])
    await save(codex)
    await post('Now you.')
    if (when === 'working') {
      await report(0, 'success')
    }
    await eventually(async () => expect(await rig.journal().queuedMessages.list()).toHaveLength(1))
    await mail('Worker asks: should I go on?')
    await settle(1)
    expect(said(1)).toContain('should I go on?')
    expect(ran[1]).toContain('claude:')
    rig.host.publishChildWorkEvidence(SEAT, [
      { type: 'ended', observedAt: HOST_TEST_NOW, handle, outcome: 'succeeded' }
    ])
    await settle(2)
    expect(ran[2]).toBe('codex:gpt-5.4')
    expect(said(2)).toContain('Now you.')
  }
)

it('delivers a post and the worker’s mail while a worker it started has an open task', async () => {
  const { db, ran, save, post, mail, settle, said } = await switchRoom()
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Check the logs' })
  db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term-worker',
    creator: { kind: 'system', starter: SEAT },
    maxDepth: 5
  })
  await post('Read the plan.')
  await settle(0)
  await save(codex)
  await post('Now you.')
  await settle(1)
  await mail('Worker asks: should I go on?')
  await settle(2)
  expect(said(2)).toContain('should I go on?')
  expect(ran.slice(1)).toEqual(['codex:gpt-5.4', 'codex:gpt-5.4'])
})
