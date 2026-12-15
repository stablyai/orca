import { publishAcceptedAccountMove } from '../../structured-agent-session-orca-note'
import { projectStructuredAgentSessionMessages } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { expect, it, vi } from 'vitest'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

it.each(['accepted', 'rejected'])(
  'waits for the next manual turn after a switch (%s)',
  async (outcome) => {
    const homeA = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-move-divider-a' }
    const homeB = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-move-divider-b' }
    let currentHome = homeA
    const rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      attach: { accountHome: homeA },
      acquiredAccountHome: () => currentHome,
      hostDeps: { launchAccountHome: async () => currentHome },
      now: () => NOW + 1,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        accountWitness: () => currentHome.path,
        usableStartAccount: () => ({ label: 'Personal Claude' })
      }
    })
    try {
      const { host, store } = rig
      const { journal } = await host.conversation(SESSION)
      await host.setSessionTabVisibility(SESSION, true)
      await eventually(() =>
        expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
      )
      await appendUsageLimitedTurn(journal, {
        resetsAt: RESET,
        fence: store.getRecord(SESSION)!.lease.runtimeFence
      })

      // Switch accounts with auto-continue off: no divider written, launchedAccount unchanged, limit cut intact.
      currentHome = homeB
      await host.usageLimitContinue.tick()
      const beforeSend = (await readTestJournalSnapshot(journal)).items
      expect(beforeSend.some((i) => i.body.kind === 'status' && /Moved to/.test(i.body.text))).toBe(
        false
      )
      expect(store.getRecord(SESSION)?.launchedAccount?.accountHome).toEqual(homeA)
      const cut = await journal.reads.usageLimitCut()
      expect(cut).not.toBeNull()
      const state = host.usageLimitContinue.readState(SESSION, cut)
      expect(state?.continueAt ?? state?.resetsAt).toBe(RESET)

      let id = await rig.workingSend()
      const child = host.collaboratorsForTests().sessions.get(SESSION)?.child
      const moves = async () =>
        (await readTestJournalSnapshot(journal)).items.flatMap((item) =>
          item.body.kind === 'status' && item.body.text.startsWith('Moved to ')
            ? [item.body.text]
            : []
        )
      expect(await moves()).toEqual([])
      if (outcome === 'rejected') {
        const active = host.collaboratorsForTests().sessions.get(SESSION)!
        const cursor = (await readTestJournalSnapshot(journal)).cursor
        const receipt = (clientMessageId: string) => ({
          clientMessageId,
          providerItemId: 'late',
          cursor,
          acceptedAt: NOW
        })
        child!.pendingAccountMove!.submissions.add('concurrent')
        await rig.settleRejected(id, 'Rejected before turn start')
        expect((await rig.submission(id))?.dispatchState).toBe('rejected')
        expect(await moves()).toEqual([])
        expect(child?.pendingAccountMove?.submissions).toEqual(new Set(['concurrent']))
        publishAcceptedAccountMove(active, {
          items: [],
          cards: [],
          receipts: [receipt('stale-child'), receipt(id)],
          promptDispatches: [{ clientMessageId: 'concurrent', state: 'unknown' }]
        })
        expect(child?.pendingAccountMove?.submissions).toEqual(new Set(['concurrent']))
        id = await rig.workingSend()
        expect(host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
      }
      await rig.settleAccepted(id, 'personal')
      await eventually(async () => expect(await moves()).toEqual(['Moved to Personal Claude.']))
      await rig.settleAccepted(id, 'personal')
      const { items, submissions } = await readTestJournalSnapshot(journal)
      const rows = projectStructuredAgentSessionMessages(items, [], submissions)
      const userIndex = rows.findIndex((row) => row.id === agentJournalSubmissionKey(id))
      expect(rows[userIndex - 1]?.blocks[0]).toMatchObject({ text: 'Moved to Personal Claude.' })
      expect(store.getRecord(SESSION)?.launchedAccount?.accountHome).toEqual(homeB)
      expect(await journal.reads.usageLimitCut()).toBeNull()
      const next = await rig.workingSend()
      await rig.settleAccepted(next, 'next-turn')
      expect(await moves()).toEqual(['Moved to Personal Claude.'])
    } finally {
      await rig.dispose()
    }
  }
)

it('writes Moved to divider on next turn start even when the target account is cooling down or spent', async () => {
  const homeA = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-move-divider-cool-a' }
  const homeB = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-move-divider-cool-b' }
  let currentHome = homeA
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: homeA },
    acquiredAccountHome: () => currentHome,
    hostDeps: { launchAccountHome: async () => currentHome },
    now: () => NOW + 1,
    usageLimitAutoContinue: {
      isEnabled: () => false,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => currentHome.path,
      usableStartAccount: () => null,
      launchedAccountLabel: () => ({ label: 'Cooling Personal Claude' })
    }
  })
  try {
    const { host, store } = rig
    const { journal } = await host.conversation(SESSION)
    await host.setSessionTabVisibility(SESSION, true)
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await appendUsageLimitedTurn(journal, {
      resetsAt: RESET,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    currentHome = homeB
    rig.dispatch.mockResolvedValueOnce({
      state: 'accepted',
      providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: 'cooling' }
    })
    const sent = rig.send('Force send on cooling account')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const items = (await readTestJournalSnapshot(journal)).items
      expect(
        items.some(
          (i) => i.body.kind === 'status' && i.body.text === 'Moved to Cooling Personal Claude.'
        )
      ).toBe(true)
    })
  } finally {
    await rig.dispose()
  }
})

it.each(['b', 'c'])(
  'names the Codex child that accepts after a selection race (%s)',
  async (accepted) => {
    const home = { variable: 'CODEX_HOME', path: '/tmp/codex-move-shared' }
    let selected = 'a'
    const sources = usageLimitAccountSources({
      settings: (): Record<string, unknown> => ({
        activeCodexManagedAccountId: selected,
        codexManagedAccounts: [
          { id: 'b', email: 'B' },
          { id: 'c', email: 'C' }
        ]
      }),
      rateLimits: () => null,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: () => ({})
    })
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      attach: { accountHome: home },
      acquiredAccountHome: () => home,
      accountKey: () => selected,
      // A bound launch can stay on B or the final account check can require a new child on C.
      launchAccountKey: () => (selected === 'c' ? accepted : selected),
      now: () => NOW + 1,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        launchedAccountLabel: sources.launchedAccountLabel
      }
    })
    try {
      const { host, store } = rig
      const { journal } = await host.conversation(SESSION)
      await host.setSessionTabVisibility(SESSION, true)
      await eventually(() => expect(store.getRecord(SESSION)?.launchedAccount?.accountId).toBe('a'))
      await appendUsageLimitedTurn(journal, {
        resetsAt: RESET,
        fence: store.getRecord(SESSION)!.lease.runtimeFence
      })
      const read = journal.reads.usageLimitCut.bind(journal.reads)
      const spy = vi.spyOn(journal.reads, 'usageLimitCut').mockImplementation((options) => {
        if (options?.excludeSubmission !== undefined) {
          selected = 'c'
        }
        return read(options)
      })
      selected = 'b'
      const id = await rig.workingSend()
      expect(selected).toBe('c')
      const launched = store.getRecord(SESSION)?.launchedAccount
      expect(launched?.accountId).toBe(accepted)
      expect(rig.dispatch.mock.calls[0]![0].fence).toBe(launched?.fence)
      selected = accepted === 'b' ? 'c' : 'b'
      await rig.settleAccepted(id, 'account-turn')
      await eventually(async () => {
        const { items } = await readTestJournalSnapshot(journal)
        expect(
          items.flatMap((i) =>
            i.body.kind === 'status' && i.body.text.startsWith('Moved to ') ? [i.body.text] : []
          )
        ).toEqual([accepted === 'b' ? 'Moved to B.' : 'Moved to C.'])
      })
      spy.mockRestore()
    } finally {
      await rig.dispose()
    }
  }
)
