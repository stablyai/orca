import { expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { readSavedUsageLimitSweepCut } from '../../recovery/structured-agent-session-usage-limit-chain'

it.each(['claude', 'codex', 'manual'] as const)(
  'keeps a bounded %s quota lineage across restart and a new request',
  async (mode) => {
    const provider = mode === 'manual' ? 'claude' : mode
    let floor = 0
    let spent = false
    let current = 0
    const checked: string[] = []
    let now = NOW
    let enabled = false
    const id = () => `account-${current}`
    const home = () => ({
      variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
      path: `/tmp/orca-chain-${id()}`
    })
    const adapter: AutomaticSwitchAdapter = {
      provider,
      label: provider,
      after: () => floor,
      idle: () => true,
      historyTarget: id,
      stateKey: id,
      accountCount: () => 7,
      canFollow: async (_, valid) => {
        checked.push(id())
        return valid()
      },
      switch: async ({ cuts, commitAtCut }) => {
        const trigger = cuts[0]!
        if (trigger.cut.quota?.retries === 5) {
          return { reasons: [{ cut: trigger, reason: 'all-cooling-down' }] }
        }
        if (current === 6 && trigger.cut.quota?.visited.length === 7) {
          return {
            reasons: [],
            recovered: new Map([[trigger, trigger.cut.quota.visited[0]!.reset!]])
          }
        }
        if (
          trigger.cut.quota?.visited.length === 7 ||
          current >= 6 ||
          trigger.launchedAccountId !== id()
        ) {
          return
        }
        return commitAtCut(trigger, async () => {
          current++
          return { ...trigger, handled: cuts, movedTo: id() }
        })
      }
    }
    const rig = await createQueuedMessageTestRig({
      ...(provider === 'claude' ? { agent: provider } : {}),
      restartable: true,
      attach: { accountHome: home() },
      acquiredAccountHome: home,
      accountKey: id,
      hostDeps: { launchAccountHome: async () => home() },
      now: () => now,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => enabled,
        isAutomaticAccountSwitchingOn: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        accountWitness: id,
        usableStartAccount: () => (spent && current === 6 ? null : { label: id() }),
        automaticSwitchAdapters: new Map([[provider, adapter]])
      }
    })
    try {
      const { host, store } = rig
      await host.setSessionTabVisibility(SESSION, true)
      await eventually(() =>
        expect(store.getRecord(SESSION)?.launchedAccount?.accountId).toBe(id())
      )
      const { journal } = await host.conversation(SESSION)
      const worker = await rig.workingSend({ internal: true })
      await rig.settleAccepted(worker, 'worker')
      rig.dispatch.mockClear()
      let userItemId = agentJournalSubmissionKey(worker)
      for (let n = 0; n < 7; n++) {
        now += 1000
        enabled = false
        await appendUsageLimitedTurn(journal, {
          at: now,
          name: `turn-${n}`,
          fence: store.getRecord(SESSION)!.lease.runtimeFence,
          userItemId,
          resetsAt: n === 0 ? now + 2000 : now + 3600000
        })
        const cut = await journal.reads.usageLimitCut()
        expect(cut?.chain).toBe(n)
        if (n > 0) {
          expect(cut?.quota?.visited.map((v) => v.id)).toEqual(
            Array.from({ length: n + 1 }, (_, i) => `account-${i}`)
          )
        }
        if (n === 6) {
          break
        }
        now += 10
        enabled = true
        await host.usageLimitContinue.tick()
        await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(n + 1))
        const sent = rig.dispatch.mock.calls[n]![0].clientMessageId
        await rig.settleAccepted(sent, String(n + 1))
        userItemId = agentJournalSubmissionKey(sent)
      }
      expect(await journal.reads.usageLimitCutBounded(8)).toMatchObject({
        bounded: true,
        cut: null
      })
      const final = await journal.reads.usageLimitCut()
      spent = true
      await rig.restartHostProcess()
      expect(
        await readSavedUsageLimitSweepCut(
          rig.host.collaboratorsForTests().deps.journalDatabase,
          SESSION
        )
      ).toEqual(final)
      now += 10
      enabled = true
      await rig.host.usageLimitContinue.tick()
      expect(rig.host.usageLimitContinue.readState(SESSION, final)).toMatchObject({
        state: 'scheduled',
        continueAt: final!.turnEndedAt! + 1
      })
      expect(rig.dispatch.mock.calls).toHaveLength(6)
      expect(current).toBe(6)
      if (mode !== 'manual') {
        for (const elapsed of [20000, 150000]) {
          now = final!.turnEndedAt! + elapsed
          await rig.host.usageLimitContinue.tick()
          expect(rig.dispatch.mock.calls).toHaveLength(6)
          expect(current).toBe(6)
        }
      }
      current = 0
      if (mode === 'manual') {
        floor = now
        now += 20000
        await rig.host.usageLimitContinue.tick()
        const schedule = rig.host.usageLimitContinue.readState(SESSION, final)
        expect(schedule).toMatchObject({ state: 'scheduled', resetsAt: final!.resetsAt })
        expect(schedule?.continueAt).toBeUndefined()
        expect(rig.dispatch.mock.calls).toHaveLength(6)
        return
      }
      for (let retry = 1; retry <= 5; retry++) {
        now += 20000
        await rig.host.usageLimitContinue.tick()
        await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(6 + retry))
        if (retry === 1) {
          expect(checked).toContain('account-0')
          expect(rig.store.getRecord(SESSION)?.launchedAccount?.accountId).toBe('account-0')
        }
        const sent = rig.dispatch.mock.calls[5 + retry]![0].clientMessageId
        await rig.settleAccepted(sent, `retry-${retry}`)
        const active = (await rig.host.conversation(SESSION)).journal
        await appendUsageLimitedTurn(active, {
          at: now,
          name: `turn-retry-${retry}`,
          userItemId: agentJournalSubmissionKey(sent),
          fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
          resetsAt: now + 1000
        })
        expect((await active.reads.usageLimitCut())?.quota?.retries).toBe(retry)
      }
      const capped = (await (await rig.host.conversation(SESSION)).journal.reads.usageLimitCut())!
      const verdict = rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, capped.turnItemId)
      await rig.host.usageLimitContinue.tick()
      expect(await verdict).toBe('stays')
      expect(rig.host.usageLimitContinue.exhaustionReason(SESSION, capped)).toBeUndefined()
      now += 20000
      await rig.host.usageLimitContinue.tick()
      expect(await rig.host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'failed' })
      expect(rig.dispatch.mock.calls).toHaveLength(11)
      const fresh = await rig.workingSend({
        fence: rig.store.getRecord(SESSION)!.lease.runtimeFence
      })
      await rig.settleAccepted(fresh, 'fresh')
      await appendUsageLimitedTurn((await rig.host.conversation(SESSION)).journal, {
        at: now,
        name: 'turn-fresh',
        userItemId: agentJournalSubmissionKey(fresh),
        fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
        resetsAt: now + 3600000
      })
      expect(
        await (await rig.host.conversation(SESSION)).journal.reads.usageLimitCut()
      ).toMatchObject({ chain: 0 })
    } finally {
      await rig.dispose()
    }
  }
)
