import { expect, it } from 'vitest'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

it.each([null, RESET])('keeps the provider reset (%s) until an explicit wake', async (resetsAt) => {
  let now = NOW + 1
  const homeA = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-manual-a' }
  const homeB = { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude-manual-b' }
  let currentHome = homeA
  let usable: { label: string } | null = { label: 'Personal Claude' }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: homeA },
    acquiredAccountHome: () => currentHome,
    hostDeps: { launchAccountHome: async () => currentHome },
    now: () => now,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      automaticSwitchAdapters: new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            idle: () => true,
            after: () => (currentHome === homeA ? 0 : now),
            stateKey: () => currentHome.path,
            canFollow: async (_entry, current) => current(),
            switch: async ({ cuts }) => ({
              reasons: cuts.map((cut) => ({ cut, reason: 'all-cooling-down' as const }))
            })
          }
        ]
      ]),
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => currentHome.path,
      usableStartAccount: () => usable
    }
  })
  try {
    const { host, store } = rig
    const { journal } = await host.conversation(SESSION)
    const waiting =
      'All saved Claude accounts are out of usage. This chat will continue once one resets.'
    const items = async () => (await readTestJournalSnapshot(journal)).items
    const userCount = async () =>
      (await items()).filter((i) => i.body.kind === 'message' && i.body.role === 'user').length
    const notices = async () =>
      (await items()).flatMap((i) => (i.body.kind === 'status' ? [i.body.text] : []))
    await host.setSessionTabVisibility(SESSION, true)
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    await appendUsageLimitedTurn(journal, {
      resetsAt,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    await host.usageLimitContinue.tick()
    expect(await notices()).toContain(waiting)
    const before = await userCount()
    currentHome = homeB
    await host.usageLimitContinue.tick()
    now += 180_000
    await host.usageLimitContinue.tick()
    const cut = await journal.reads.usageLimitCut()
    expect(cut).not.toBeNull()
    expect(await notices()).not.toContain(waiting)
    const state = host.usageLimitContinue.readState(SESSION, cut)
    expect(state?.continueAt ?? state?.resetsAt).toBe(resetsAt ?? undefined)
    expect(await userCount()).toBe(before)
    expect(await notices()).not.toContain('Moved to Personal Claude.')
    usable = null
    expect(await host.usageLimitContinue.wakeMovedSessions([SESSION])).toEqual([])
    expect(await userCount()).toBe(before)
    usable = { label: 'Personal Claude' }
    now += 20_000
    expect(await host.usageLimitContinue.wakeMovedSessions([SESSION, 'missing'])).toEqual([SESSION])
    expect(await userCount()).toBe(before + 1)
    await eventually(() => expect(rig.dispatch.mock.calls.length).toBe(1))
    expect(await notices()).not.toContain('Moved to Personal Claude.')
    await rig.settleAccepted(rig.dispatch.mock.calls[0]![0].clientMessageId, 'automatic')
    await eventually(async () => expect(await notices()).toContain('Moved to Personal Claude.'))
  } finally {
    await rig.dispose()
  }
})
