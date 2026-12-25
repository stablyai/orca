import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { applyAgentSessionStatusEvent } from '../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import { selectBotRowLine, type BotRowLineReader } from '../../shared/bots/sidebar/bot-row-line'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { botLocation, createBotHarness } from './bot-home-wiring.test-fixture'
import { makeTestBot } from './bot.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

type FinishedChat = { paneKey: string; at: number; text: string | null }

const FINISHED_CHATS: BotRowLineReader<FinishedChat> = {
  paneKey: (row) => row.paneKey,
  subagent: () => false,
  live: () => false,
  needsYou: () => false,
  updatedAt: (row) => row.at,
  status: (row) => row.text,
  at: (row) => row.at
}

function clearHome(rig: QueuedMessageTestRig) {
  return rig.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: {
      sessionId: 'owner-home',
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: rig.store.getConversation('owner-home')!.currentFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.conversationCommand',
        sessionId: 'owner-home',
        fields: { command: 'clear' }
      })
    },
    command: 'clear'
  })
}

describe('a Home Chat cleared in place begins again', () => {
  it('drops side chats that finished before /clear from the row, and shows later replies', async () => {
    const initial = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      folderWorkspaceId: 'home-bot-1',
      chatSessionId: 'owner-home',
      chatAgent: 'claude'
    })
    const env = await createBotHarness(initial, tempDirs)
    // Journal rows are dated by the real clock, so the host reads the same one.
    vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
    const tick = () => vi.setSystemTime(Date.now() + 1_000)
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      sessionId: 'owner-home',
      restartable: true,
      now: () => Date.now(),
      location: botLocation(initial.folderWorkspaceId),
      hostDeps: {
        isBotHome: env.wiring.isBotHome,
        onContextCleared: env.wiring.onContextCleared
      }
    })
    const statuses = new Map<string, AgentSessionStatusSummary>()
    rig.host.subscribeStatus({
      id: 'row',
      emit: (event) => void applyAgentSessionStatusEvent(statuses, event)
    })
    const side = { paneKey: chatPaneKey('side-chat'), title: 'Side chat' }
    let sideReply = { at: Date.now(), text: 'Old side reply' }
    const rowText = () => {
      const home = statuses.get('owner-home')
      const line = selectBotRowLine(
        {
          paused: false,
          chatSessionId: env.bot().chatSessionId,
          chatStartedAt: env.bot().chatStartedAt,
          links: [],
          chats: [side],
          waits: [],
          now: Date.now(),
          rows: [
            ...(home
              ? [
                  {
                    paneKey: chatPaneKey('owner-home'),
                    at: home.updatedAt,
                    text: home.lastAssistantMessage ?? null
                  }
                ]
              : []),
            { paneKey: side.paneKey, ...sideReply }
          ]
        },
        FINISHED_CHATS
      )
      return line?.kind === 'activity' ? line.text : null
    }
    const replyInHome = async (turnId: string, text: string) => {
      const fence = rig.store.getConversation('owner-home')!.currentFence
      const { id, result } = rig.send(turnId, undefined, { fence })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect(await rig.submission(id, 'owner-home')).toHaveProperty('handedOverAt')
      )
      await rig.settleAccepted(id, turnId)
      const row = (uuid: string) => ({
        provider: 'claude' as const,
        sessionId: HOST_TEST_THREAD,
        uuid: `${turnId}-${uuid}`
      })
      const scope = { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      const turn = { kind: 'turn' as const, turnId, userItemId: `orca:${id}` }
      const events = rig.providerEvents()
      events.appendItem(row('turn'), { ...turn, state: 'running' }, scope)
      events.appendItem(
        row('reply'),
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        scope
      )
      events.appendItem(row('turn'), { ...turn, state: 'completed', outcome: 'success' }, scope)
      events.publish()
      await rig.host.flushStreamedEvents('owner-home')
    }
    try {
      tick()
      await replyInHome('turn-1', 'First Home reply')
      await eventually(() => expect(rowText()).toBe('First Home reply'))

      tick()
      const clearedAt = Date.now()
      expect(await clearHome(rig)).toMatchObject({ ok: true })
      await eventually(() =>
        expect(statuses.get('owner-home')?.lastAssistantMessage).toBeUndefined()
      )
      await eventually(() => expect(rowText()).toBeNull())
      expect(env.bot().chatStartedAt).toBe(clearedAt)

      tick()
      sideReply = { at: Date.now(), text: 'New side reply' }
      expect(rowText()).toBe('New side reply')

      tick()
      await replyInHome('turn-2', 'Second Home reply')
      await eventually(() => expect(rowText()).toBe('Second Home reply'))
    } finally {
      vi.useRealTimers()
      await rig.dispose()
    }
  })
})
