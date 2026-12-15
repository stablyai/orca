import { expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { buildAgentFailureNotificationText } from '../../../../ipc/notifications/agent-failure-notification-body'
import {
  agentSessionFailureFact,
  readWholeAgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentSessionAttentionFailure,
  type AgentSessionAttentionEdge
} from '../../../../../shared/agent-session/view/agent-session-attention'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

for (const provider of ['codex', 'claude'] as const) {
  it.each(
    [false, true].flatMap((background) =>
      ['success', 'spent', 'signed-out'].map((end) => ({ background, end }))
    )
  )(
    `releases one ${provider} completion after two moves ($end, background $background)`,
    async ({ background, end }) => {
      let account = 'a'
      let now = NOW
      const home = () => ({
        variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
        path: `/tmp/quota-end-${account}`
      })
      const label = provider === 'claude' ? 'Claude' : 'Codex'
      const adapter: AutomaticSwitchAdapter = {
        provider,
        label,
        after: () => 0,
        idle: () => true,
        stateKey: () => account,
        historyTarget: () => account,
        accountCount: () => 3,
        canFollow: async (_, valid) => valid(),
        switch: async ({ cuts, commitAtCut }) => {
          const cut = cuts[0]!
          if (account === 'c') {
            return {
              reasons: [
                { cut, reason: end === 'signed-out' ? 'not-signed-in' : 'all-cooling-down' }
              ]
            }
          }
          return commitAtCut(cut, async () => {
            account = account === 'a' ? 'b' : 'c'
            return { ...cut, handled: cuts, movedTo: account }
          })
        }
      }
      const rig = await createQueuedMessageTestRig({
        ...(provider === 'claude' ? { agent: provider } : {}),
        restartable: true,
        attach: { accountHome: home() },
        acquiredAccountHome: home,
        accountKey: () => account,
        hostDeps: { launchAccountHome: async () => home() },
        now: () => now,
        usageLimitAutoContinue: {
          isEnabled: () => true,
          isAccountSwitchingEnabled: () => true,
          isAutomaticAccountSwitchingOn: () => true,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {},
          accountWitness: () => account,
          usableStartAccount: () => ({ label: account }),
          automaticSwitchAdapters: new Map([[provider, adapter]])
        }
      })
      try {
        const { host, store } = rig
        await (background
          ? store.setSessionTabVisibility(SESSION, false, undefined, { background: true })
          : host.setSessionTabVisibility(SESSION, true))
        await eventually(() =>
          expect(store.getRecord(SESSION)?.launchedAccount?.accountId).toBe('a')
        )
        const { journal } = await host.conversation(SESSION)
        const delivery = host.collaboratorsForTests().clientDelivery
        const publish = async () => {
          delivery.publishJournal(SESSION, journal)
          await delivery.drainStatusWrites()
        }
        const edges: AgentSessionAttentionEdge[] = []
        host.subscribeTurnCompletions({
          id: 'alerts',
          includePrompts: true,
          emit: (event) => {
            if (event.type === 'completion') {
              edges.push(event)
            }
          }
        })
        let userItemId: string | undefined
        const resetsAt = NOW + 3600000
        for (let n = 0; n < 3; n++) {
          now += 1000
          const fence = store.getRecord(SESSION)!.lease.runtimeFence
          const turnId = `turn-${n}`
          const key = { provider: 'orca' as const, clientMessageId: turnId }
          const turnItemId = agentJournalItemKey(key)
          const turn = {
            kind: 'turn' as const,
            turnId,
            providerTurnId: turnId,
            startedAt: now - 50,
            userItemId
          }
          const root = { fence, turnScope: { kind: 'thread' as const } }
          await journal.appendItem(key, { ...turn, state: 'running' }, root)
          await publish()
          if (n === 2 && end === 'success') {
            await journal.appendItem(
              key,
              { ...turn, state: 'completed', outcome: 'success', completedAt: now - 1 },
              root
            )
            break
          }
          await journal.appendItem(
            { provider: 'orca', clientMessageId: `limit-${n}` },
            {
              kind: 'status',
              ...agentSessionFailureWords(
                agentSessionFailureFact('usageLimitReached', {
                  usageLimit:
                    provider === 'codex' && n === 2 ? {} : { resetsAt, window: 'weeklyModel' }
                }),
                { surface: 'row' }
              )
            },
            { fence, turnScope: { kind: 'turn', turnItemId } }
          )
          await journal.appendItem(
            key,
            { ...turn, state: 'completed', outcome: 'failure', completedAt: now - 1 },
            root
          )
          await publish()
          const verdict = host.usageLimitContinue.awaitLimitSwitch(SESSION, turnItemId)
          await host.usageLimitContinue.tick()
          expect(await verdict).toBe(n === 2 ? 'stays' : 'moved')
          if (n === 2) {
            break
          }
          expect(edges).toHaveLength(0)
          await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(n + 1))
          const sent = rig.dispatch.mock.calls[n]![0].clientMessageId
          await rig.settleAccepted(sent, String(n + 1))
          userItemId = agentJournalSubmissionKey(sent)
        }
        await publish()
        await publish()
        await eventually(() => expect(edges).toHaveLength(1))
        expect(edges[0]).toMatchObject({
          completion: {
            turnId: 'turn-2',
            sessionId: SESSION,
            outcome: end === 'success' ? 'success' : 'failure'
          }
        })
        if (end !== 'spent') {
          expect(agentSessionAttentionFailure(edges[0]!)).not.toHaveProperty('agentFailureReason')
          return
        }
        expect(agentSessionAttentionFailure(edges[0]!)).toMatchObject({
          agentFailure: {
            kind: 'usageLimitReached',
            ...(provider === 'claude' ? { usageLimit: { window: 'weeklyModel', resetsAt } } : {})
          },
          agentFailureReason: `All saved ${label} accounts are out of usage. This chat will continue once one resets.`
        })
        const text = buildAgentFailureNotificationText(
          {
            source: 'agent-task-complete',
            agentType: provider,
            agentState: 'done',
            agentTurnOutcome: 'failure',
            ...JSON.parse(JSON.stringify(agentSessionAttentionFailure(edges[0]!)))
          },
          (_, fallback) => fallback,
          true,
          (text) => text
        )
        expect(text?.split('All saved ')).toHaveLength(2)
        if (provider === 'codex') {
          expect(text).toBe(
            'Codex hit its usage limit. All saved Codex accounts are out of usage. This chat will continue once one resets.'
          )
        }
      } finally {
        await rig.dispose()
      }
    }
  )
}

it('round trips only known limit details', () => {
  const kind = 'usageLimitReached'
  for (const usageLimit of [
    { window: undefined, resetsAt: undefined },
    { window: 'weekly' },
    { resetsAt: NOW },
    { window: 'session', resetsAt: NOW }
  ] as const) {
    const wire = JSON.parse(JSON.stringify(agentSessionFailureFact(kind, { usageLimit })))
    expect(readWholeAgentSessionFailureFact(wire)).toStrictEqual(
      usageLimit.window || usageLimit.resetsAt ? { kind, usageLimit } : { kind }
    )
  }
  for (const usageLimit of [{}, { window: 'weekly', unknown: true }]) {
    expect(readWholeAgentSessionFailureFact({ kind, usageLimit })).toBeUndefined()
  }
})
