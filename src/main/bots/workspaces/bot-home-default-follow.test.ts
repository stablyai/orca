import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { botLocation, createBotHarness } from './bot-home-wiring.test-fixture'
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
