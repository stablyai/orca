import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { updateBot } from '../../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../../runtime/rpc/core'
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { botForFreshRun } from '../../automations/bot-run-target'
import { runWithActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import { HOST_TEST_SESSION as SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { stageTarget } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-staged-target.test-fixture'
import { botLocation, createBotHarness } from './bot-home-wiring.test-fixture'
import { botHomeLifecycle } from './bot-home-lifecycle'
import { makeTestBot } from '../core/bot.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

const tempDirs: string[] = []
const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

it('refuses a turned-off replacement before closing the current Home', async () => {
  const bot = makeTestBot({ agent: 'claude', agentCopy: 'claude.off', chatSessionId: 'old-home' })
  const closeChat = vi.fn(async () => ({ stopped: true }))
  const setHome = vi.fn()
  const refuse = () => {
    throw new Error('This agent copy is turned off.')
  }
  const createChat = vi.fn(async () => refuse())
  const deps = {
    bots: { list: () => [bot], setHome },
    assertCanStartChat: refuse,
    closeChat,
    createChat
  }
  const host = { deps: { store: { getConversation: () => ({ sessionId: 'old-home' }) } } }
  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused Home replacement needs only its preflight and the old chat.
    botHomeLifecycle(deps as never).replace(host as never, bot, 'owner')
  ).rejects.toThrow('turned off')
  expect(closeChat).not.toHaveBeenCalled()
  expect(createChat).not.toHaveBeenCalled()
  expect(setHome).not.toHaveBeenCalled()
  expect(bot.chatSessionId).toBe('old-home')
})

async function sendMail(
  rig: QueuedMessageTestRig,
  sessionId: string,
  text: string,
  from: { kind: 'agent'; handle: string; type: 'worker_done' | 'status' }
) {
  const source: AgentMessageSource = {
    kind: 'agent',
    senders: [
      {
        party: {
          address: from.handle,
          terminalHandle: null,
          orcaSessionId: null
        },
        name: from.handle
      }
    ],
    orchestration: null
  }
  return rig.send(text, 'queue-if-active', {
    fence: rig.store.getConversation(sessionId)!.currentFence,
    from: source
  }).result
}

function trackDispatchedProviders(rig: QueuedMessageTestRig): string[] {
  const dispatchedProviders: string[] = []
  const origDispatch = rig.dispatch.getMockImplementation()
  rig.dispatch.mockImplementation(async (input) => {
    dispatchedProviders.push(rig.store.getRecord(input.sessionId)!.provider)
    if (origDispatch) {
      return origDispatch(input)
    }
    return {
      state: 'accepted',
      providerIdentity: {
        provider: 'claude',
        sessionId: input.sessionId,
        uuid: `item-${dispatchedProviders.length}`
      }
    }
  })
  return dispatchedProviders
}

it('keeps the confirmed Home setup for fresh runs until the saved default catches up', async () => {
  const bot = makeTestBot({ agent: 'claude', chatAgent: 'claude', chatSessionId: SESSION })
  const env = await createBotHarness(bot, tempDirs)
  const location = botLocation(bot.folderWorkspaceId)
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    location,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      onProviderSwitched: env.wiring.onProviderSwitched,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  try {
    const pick = { agent: 'codex', options: { model: 'gpt-5.4', effort: 'high' } } as const
    const fresh = (saved = bot) =>
      botForFreshRun({ bot: saved, workspaceId: location.workspaceId }, rig.store)
    const setup = { agent: 'codex', launch: { model: 'gpt-5.4', options: { effort: 'high' } } }
    await runWithActiveRpcCaller({ kind: 'desktop' }, () => stageTarget(rig, pick))
    expect(fresh().agent).toBe('claude')
    await runWithActiveRpcCaller({ kind: 'desktop' }, () =>
      stageTarget(rig, { ...pick, confirmedHomeSwitch: true })
    )
    expect(fresh()).toMatchObject(setup)
    // Both Settings saves can reach the scheduler before either reaches Home.
    const launch = { model: 'claude-sonnet-4-6' }
    await env.bots.update(bot.id, { launch })
    expect(fresh(env.bot())).toMatchObject({ agent: 'claude', launch })
    await env.bots.update(bot.id, { launch: null })
    expect(fresh(env.bot()).agent).toBe('claude')
    await runWithActiveRpcCaller({ kind: 'desktop' }, () =>
      stageTarget(rig, { ...pick, confirmedHomeSwitch: true })
    )
    const confirmed = env.bot()
    expect(fresh(confirmed)).toMatchObject(setup)
    await rig.send('Use this agent', undefined, { targetSelection: pick }).result
    await eventually(() => expect(env.bot().chatAgent).toBe('codex'))
    await rig.crashRestartHostFromDisk()
    // A restart can recover Home's commit with only the old bot snapshot.
    expect(fresh(confirmed)).toMatchObject(setup)
    await env.bots.update(bot.id, { agent: 'claude' })
    expect(fresh(env.bot()).agent).toBe('claude')
  } finally {
    await rig.dispose()
  }
})

describe('owner Home Chat follows saved bots.update({ agent }) in-place', () => {
  it('does not cut off an active or paused turn, and switches prequeued mail before starting the next turn', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial, tempDirs)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => (target === 'codex' ? codexHome : claudeHome),
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    const dispatchedProviders = trackDispatchedProviders(rig)
    try {
      // Start an active turn on claude.
      const activeId = await rig.workingSend()
      expect(dispatchedProviders).toEqual(['claude'])

      // Prequeue mail while active, then pause the bot and switch its saved default to codex.
      const queuedMail = await sendMail(rig, 'owner-home', 'Prequeued callback', {
        kind: 'agent',
        handle: 'orca_session_id:worker-2',
        type: 'worker_done'
      })
      expect(queuedMail.ok).toBe(true)
      await env.bots.update('bot-1', { paused: true, agent: 'codex' })

      // Active turn must remain on claude and must not be cut off.
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      expect(dispatchedProviders).toEqual(['claude'])

      // Complete the active claude turn and resume: prequeued mail must switch to codex with zero extra claude turns.
      await env.bots.update('bot-1', { paused: false })
      await rig.settleAccepted(activeId, 'turn-1')

      await eventually(() => {
        expect(dispatchedProviders).toEqual(['claude', 'codex'])
        expect(rig.store.getRecord('owner-home')?.provider).toBe('codex')
        expect(env.bot().chatAgent).toBe('codex')
      })
    } finally {
      await rig.dispose()
    }
  })

  it('fails closed on account lookup failure, unavailable target, and unreadable record without charging the old provider', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial, tempDirs)
    let unreadable = false
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        resolveSwitchAccountHome: async (target) => {
          if (target === 'codex') {
            throw new Error('Codex account unavailable')
          }
          return claudeHome
        },
        onProviderSwitched: env.wiring.onProviderSwitched,
        resolveDefaultTargetSelection: env.wiring.resolveDefaultTargetSelection
      }
    })
    rig.store.isSessionUnreadable = (id: string) => unreadable && id === 'owner-home'
    try {
      // 1. Account lookup failure fails closed.
      await env.bots.update('bot-1', { agent: 'codex' })
      const failedLookup = await sendMail(rig, 'owner-home', 'Should fail closed', {
        kind: 'agent',
        handle: 'orca_session_id:worker-5',
        type: 'worker_done'
      })
      expect(failedLookup.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')
      expect(env.bot().chatAgent).toBe('claude')

      // 2. Unavailable target agent fails closed.
      await env.bots.update('bot-1', { agent: 'grok' })
      const unavailable = await sendMail(rig, 'owner-home', 'Unavailable agent', {
        kind: 'agent',
        handle: 'orca_session_id:worker-6',
        type: 'worker_done'
      })
      expect(unavailable.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
      expect(rig.store.getRecord('owner-home')?.provider).toBe('claude')

      // 3. Unreadable session record fails closed.
      await env.bots.update('bot-1', { agent: 'claude' })
      unreadable = true
      const sentUnreadable = await rig.send('Unreadable chat').result
      expect(sentUnreadable.ok).toBe(true)
      await eventually(() => {
        expect(
          rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning('owner-home')
        ).toBe(false)
      })
      expect(rig.dispatch).not.toHaveBeenCalled()
    } finally {
      await rig.dispose()
    }
  })
})

it('moves the existing Home to a saved copy and back without resetting the conversation', async () => {
  const bot = makeTestBot({ agent: 'claude', chatAgent: 'claude', chatSessionId: SESSION })
  const env = await createBotHarness(bot, tempDirs)
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    location: botLocation(bot.folderWorkspaceId)
  })
  const runtime = {
    parts: {
      bots: { records: env.bots },
      chatHost: { ensureStructuredAgentSessionHost: async () => undefined },
      host: { requireStore: () => ({ getSettings: () => ({}) }) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC only reads these runtime parts for a Home edit.
  const owner = { runtime } as unknown as RpcContext
  const change = (agentCopy: string | null) =>
    updateBot({ botId: bot.id, updates: { agentCopy } }, owner)
  try {
    setStructuredAgentSessionHost(rig.host)
    const active = await rig.workingSend()
    await change('claude.gateway')
    expect(env.bot().agentCopy).toBe('claude.gateway')
    expect(rig.store.getRecord(SESSION)?.agentCopy).toBe('claude.gateway')
    const child = rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
    await rig.settleAccepted(active, 'turn-1')
    const next = await rig.workingSend()
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child).not.toBe(child)
    await rig.settleAccepted(next, 'turn-2')
    await rig.crashRestartHostFromDisk()
    expect(rig.store.getRecord(SESSION)?.agentCopy).toBe('claude.gateway')
    setStructuredAgentSessionHost(rig.host)
    await change(null)
    expect(rig.store.getRecord(SESSION)?.agentCopy).toBeUndefined()
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
