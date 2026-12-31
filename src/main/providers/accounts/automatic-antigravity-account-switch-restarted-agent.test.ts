// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import {
  AGY_MODEL,
  createAgyHarness,
  startAgyChat
} from './automatic-antigravity-account-switch.test-support'
import { expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { QUEUED_RIG_CALLER } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { mailNotice } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import { followAgyHostMove } from './automatic-antigravity-follow'

it.each([true, false])(
  'moves from B to C after its agent restarted at the limit of B, then delivers the waiting mail once (follows the host: %s)',
  async (follows) => {
    let now = NOW
    const end = NOW + 4 * 60 * 60_000
    const h = await createAgyHarness({
      now: () => now,
      withRateLimits: true,
      onSwitched: () => AGY_HOST_SELECTION.note(h.vault())
    })
    AGY_HOST_SELECTION.note(h.vault())
    const { home } = await h.makeCut(THREAD, 'a', AGY_MODEL, end)
    const updateSettings = (patch: object) => void Object.assign(h.settings(), patch)
    const follow = followAgyHostMove(
      {
        settings: h.settings,
        isAgyHost: () => true,
        requireStore: () => ({
          getSettings: h.settings,
          updateSettings,
          flushPendingOrThrowAsync: async () => {}
        })
      },
      () => h.vault().selectedAccountId ?? null
    )
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { rig, delivered } = await startAgyChat(h, home, () => now, follows ? follow : undefined)
    try {
      const { host, store } = rig
      const ready = () =>
        eventually(() =>
          expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
        )
      await ready()
      await host.tabs.setSessionTabVisibility(SESSION, true)
      const { journal } = await host.conversation(SESSION)
      const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
      const write = async (
        turnId: string,
        state: 'running' | 'limited' | 'done',
        messageId?: string
      ) => {
        now += 10
        const itemId = agentJournalItemKey({
          provider: 'legacy',
          agent: 'antigravity',
          sessionId: SESSION,
          recordId: turnId
        })
        const turn = {
          kind: 'turn' as const,
          turnId,
          providerTurnId: turnId,
          startedAt: now - 10,
          ...(messageId ? { userItemId: agentJournalSubmissionKey(messageId) } : {}),
          ...(state === 'running'
            ? { state }
            : {
                state: 'completed' as const,
                outcome: state === 'done' ? ('success' as const) : ('failure' as const),
                completedAt: now - 5
              })
        }
        const limit = agentSessionFailureFact('usageLimitReached', {
          usageLimit: { resetsAt: end }
        })
        await journal.appendLifecycleBatch({
          settlementId: `${turnId}-${state}`,
          fence: fence(),
          mutations: [
            { kind: 'item', itemId, body: turn, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
            ...(state === 'limited'
              ? [
                  {
                    kind: 'item' as const,
                    itemId: agentJournalItemKey({
                      provider: 'orca',
                      clientMessageId: `${turnId}-limit`
                    }),
                    body: {
                      kind: 'status' as const,
                      ...agentSessionFailureWords(limit, { surface: 'row' })
                    },
                    turnScope: { kind: 'turn' as const, turnItemId: itemId }
                  }
                ]
              : [])
          ]
        })
      }
      const continued = (count: number) =>
        eventually(async () => {
          now += 10_000
          await host.usageLimitContinue.tick()
          expect(delivered).toHaveLength(count)
        })
      await write('turn-a', 'limited')
      await continued(1)
      await rig.settleAccepted(delivered[0].id, 'continue-b')
      // No sweep may move the chat before its agent has restarted.
      h.setAutomaticSwitching(false)
      await write('turn-b', 'limited', delivered[0].id)
      const launchedOnB = fence()
      const mail = rig.send('build finished', 'queue-if-active', {
        ...mailNotice(),
        fence: launchedOnB
      })
      expect(await mail.result).toMatchObject({ ok: true, value: { queued: {} } })
      // Handing mail over at a limit replaces the agent before the mail is held again.
      await host.serialize(SESSION, () =>
        host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      expect(
        await host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(fence(), {
            agent: 'antigravity',
            provider: 'antigravity',
            accountHome: home,
            providerHandle: undefined
          })
        )
      ).toMatchObject({ ok: true })
      await ready()
      expect(fence()).toBeGreaterThan(launchedOnB)
      h.setAutomaticSwitching(true)

      await continued(2)
      await rig.settleAccepted(delivered[1].id, 'continue-c')
      await write('turn-c', 'running', delivered[1].id)
      await write('turn-c', 'done', delivered[1].id)
      await eventually(() => expect(delivered).toHaveLength(3))
      expect(delivered.map((d) => d.account)).toEqual(['b', 'c', 'c'])
      expect(delivered[2].id).toBe(await rig.handoffId(mail.id))
    } finally {
      await rig.dispose()
    }
  }
)
