import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTypedBy } from '../../shared/agent-session/journal/agent-journal-typed-by'
import type { Bot } from '../../shared/bot-types'
import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { typedByOf } from '../runtime/rpc/callers/rpc-caller-typed-by'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { localBotHomeFilesystem } from './bot-home'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES } from './bot-turn-rules.test-fixture'

import { botFirstRun } from './bot-first-run'
import { BOT_FIRST_RUN_RULES as FIRST_RUN } from './bot-preamble'

const CHAT_SHARE: NonNullable<Bot['shares']>[number] = {
  kind: 'account',
  shareId: 'share-1',
  accountId: 'teammate-account',
  name: 'Synthetic teammate',
  email: 'teammate@example.test',
  addedAt: 1
}

const scenarios: {
  name: string
  worker: boolean
  stopped: boolean
  opened: boolean
  setupEnds: boolean
  deviceAccount?: string
}[] = [
  { name: 'a completed owner turn', worker: false, stopped: false, opened: true, setupEnds: true },
  {
    name: 'an owner reply with a worker still running',
    worker: true,
    stopped: false,
    opened: true,
    setupEnds: true
  },
  {
    name: 'an interruption before an owner opener is bound',
    worker: false,
    stopped: true,
    opened: false,
    setupEnds: false
  },
  {
    name: 'an interruption of a turn with an owner opener',
    worker: false,
    stopped: true,
    opened: true,
    setupEnds: true
  },
  {
    name: 'the paired owner replying through an accountless host with a live worker',
    worker: true,
    stopped: false,
    opened: true,
    setupEnds: true,
    deviceAccount: 'owner-account'
  },
  {
    name: 'a known teammate replying through an accountless host with a live worker',
    worker: true,
    stopped: false,
    opened: true,
    setupEnds: false,
    deviceAccount: CHAT_SHARE.accountId
  }
]

it.each(scenarios)(
  'prepends Home setup according to $name',
  async ({ worker, stopped, opened, setupEnds, deviceAccount }) => {
    const server = new AgentHookServer()
    let firstRun = true
    let clearCount = 0
    const context = createBotTurnContext(
      localBotHomeFilesystem,
      botFirstRun(
        () => ({
          firstRun: firstRun ? true : undefined,
          chatSessionId: SESSION,
          shares: [CHAT_SHARE]
        }),
        async () => {
          await Promise.resolve()
          if (firstRun) {
            firstRun = false
            clearCount += 1
          }
        }
      )
    )
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      hostDeps: {
        turnContext: context,
        statusSink: {
          publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
          forget: (subject) => server.dropStructuredStatus(subject),
          publishChildWork: (subject, evidence, provider, authority) =>
            server.ingestStructuredChildWork(subject, evidence, provider, authority),
          readChildWork: (subject) => server.getStructuredChildWorkViews(subject)
        }
      }
    })
    setStructuredAgentSessionHost(rig.host)
    try {
      const home = join(rig.root, 'bot-home')
      await mkdir(home)
      await writeFile(join(home, 'SOUL.md'), 'Keep this existing setup.\n')
      context.launched(
        SESSION,
        'bot',
        home,
        { soul: 'Keep this existing setup.\n', memory: '' },
        true,
        HELD_BOT_RULES,
        false
      )

      const plain: string[] = []
      const replies: string[] = []
      rig.host.subscribeTurnCompletions({
        id: 'host-turn-context',
        emit: (event) => {
          if (event.type === 'completion') {
            const { sessionId, turnId } = event.completion
            plain.push(turnId)
            context.turnEnded?.(sessionId, turnId, async (since) =>
              readTurnEndedItems(await rig.host.journalReads(sessionId), turnId, since)
            )
          }
        }
      })
      rig.host.subscribeTurnCompletions({
        id: 'host-turn-replied',
        includeHeld: true,
        emit: (event) => {
          if (event.type === 'completion') {
            const { sessionId, turnId } = event.completion
            replies.push(turnId)
            context.turnReplied?.(sessionId, turnId)
          }
        }
      })

      const send = async (text: string, count: number, typedBy?: AgentJournalTypedBy) => {
        const id = hostTestOperationId()
        expect(
          await rig.host.send(QUEUED_RIG_CALLER, {
            ...structuredAgentSessionMessageSendMutation({
              sessionId: SESSION,
              clientOperationId: id,
              expectedRuntimeFence: 1,
              body: { ...hostTestMessage(text), ...(typedBy ? { typedBy } : {}) }
            }),
            userSend: true
          })
        ).toMatchObject({ ok: true })
        await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(count))
        return {
          id,
          wireText: rig.dispatch.mock.calls[count - 1][0].body.blocks
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('\n')
        }
      }
      const journal = () => rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
      const observeTurn = (
        turnId: string,
        state: 'running' | 'completed' | 'interrupted',
        input?: string
      ) =>
        journal().appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: turnId },
          {
            kind: 'turn',
            turnId,
            state,
            ...(input ? { userItemId: agentJournalSubmissionKey(input) } : {}),
            ...(state === 'running' ? { startedAt: NOW } : { completedAt: NOW }),
            ...(state === 'completed' ? { outcome: 'success' as const } : {}),
            ...(state === 'interrupted' ? { outcome: 'cancellation' as const } : {})
          },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )

      const paired = deviceAccount
        ? typedByOf({
            caller: { kind: 'paired-device', deviceId: 'desktop-test' },
            runtime: {
              pairedDeviceAccount: () => ({ id: deviceAccount, name: 'Synthetic paired desktop' }),
              getConnectorCloud: () => null
            }
          })
        : undefined
      if (deviceAccount) {
        expect(paired).toMatchObject({ by: 'device', accountId: deviceAccount })
        expect(paired).not.toHaveProperty('own')
      }
      const first = await send('First Home message.', 1, paired)
      expect(first.wireText).toContain(FIRST_RUN)
      await rig.settleAccepted(first.id, 'first-turn')
      await observeTurn('first-turn', 'running', opened ? first.id : undefined)
      await eventually(() => expect(rig.host.readStatusSummary(SESSION)?.status).toBe('working'))
      if (worker) {
        rig.host.publishChildWorkEvidence(SESSION, [
          {
            type: 'live',
            observedAt: NOW,
            child: {
              handle: { idKind: 'task_id', id: 'independent-worker' },
              kind: 'agent',
              residency: 'background',
              state: 'working',
              stoppable: true
            }
          }
        ])
        await eventually(() =>
          expect(
            rig.host.reads
              .readChildWork(SESSION)
              ?.some((view) => view.providerId === 'independent-worker' && view.state === 'working')
          ).toBe(true)
        )
      }
      await observeTurn(
        'first-turn',
        stopped ? 'interrupted' : 'completed',
        opened ? first.id : undefined
      )
      await eventually(() => expect(replies).toEqual(['first-turn']))
      expect(plain).toEqual(worker ? [] : ['first-turn'])

      const next = await send('Same Home follow-up.', 2)
      expect(next.wireText.includes(FIRST_RUN)).toBe(!setupEnds)
      expect(clearCount).toBe(setupEnds ? 1 : 0)
      if (worker) {
        expect(plain).toEqual([])
        expect(
          rig.host.reads
            .readChildWork(SESSION)
            ?.some((view) => view.providerId === 'independent-worker' && view.state === 'working')
        ).toBe(true)
        await rig.settleAccepted(next.id, 'next-turn')
        await observeTurn('next-turn', 'running', next.id)
        await observeTurn('next-turn', 'completed', next.id)
        await eventually(() => expect(replies).toEqual(['first-turn', 'next-turn']))
        expect(plain).toEqual([])
        rig.host.publishChildWorkEvidence(SESSION, [
          {
            type: 'ended',
            observedAt: NOW + 1,
            handle: { idKind: 'task_id', id: 'independent-worker' },
            outcome: 'succeeded'
          }
        ])
        await eventually(() => expect(plain).toEqual(['next-turn']))
      }
    } finally {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  }
)
