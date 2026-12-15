import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import { expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

const claudeHome = (id: string) => ({
  variable: 'CLAUDE_CONFIG_DIR' as const,
  path: `/tmp/orca-bchat-${id}`
})

it('keeps healthy live chats on A across automatic A->B->C switches while new starts launch on C and manual switches retire A', async () => {
  let activeAccount = 'a'
  let manualFloor = 0
  let now = NOW + 10
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: claudeHome('a') },
    acquiredAccountHome: () => claudeHome(activeAccount),
    hostDeps: { launchAccountHome: async () => claudeHome(activeAccount) },
    now: () => now,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      allowSwitchForCut: () => {
        manualFloor = 0
      },
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => manualFloor,
            idle: () => true,
            stateKey: () => activeAccount,
            switch: async () => undefined
          }
        ]
      ])
    }
  })
  try {
    const { host, store } = rig
    await host.setSessionTabVisibility(SESSION, true)
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    const originalChild = host.collaboratorsForTests().sessions.get(SESSION)?.child
    expect(originalChild?.accountHome).toEqual(claudeHome('a'))

    // Automatic switches move host selection A -> B -> C without advancing the manual switch floor.
    activeAccount = 'b'
    activeAccount = 'c'
    const healthySend = rig.send('Keep working on A')
    expect(await healthySend.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(
        rig.dispatch.mock.calls.some(
          ([call]) =>
            call.sessionId === SESSION &&
            call.body.blocks.some((b) => b.type === 'text' && b.text === 'Keep working on A')
        )
      ).toBe(true)
    )
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(originalChild)
    expect(store.getRecord(SESSION)?.launchedAccount?.accountHome).toEqual(claudeHome('a'))
    // Finish the turn on A so the child is idle before testing a later manual switch.
    await rig.settleAccepted(healthySend.id, '1')
    const { journal } = await host.conversation(SESSION)
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'turn-done-on-a' },
      {
        kind: 'turn',
        turnId: 'turn-1',
        providerTurnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        startedAt: now,
        completedAt: now
      },
      { fence: store.getRecord(SESSION)!.lease.runtimeFence, turnScope: { kind: 'thread' } }
    )

    // A brand-new chat starts on the current host selection C.
    const freshId = 'session-fresh-c'
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          provider: 'claude',
          agent: 'claude',
          providerHandle: { kind: 'claude', sessionId: 'thread-fresh-c', leafUuid: null },
          accountHome: claudeHome(activeAccount),
          envelope: {
            sessionId: freshId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    ).toMatchObject({ ok: true })
    await host.setSessionTabVisibility(freshId, true)
    await eventually(() =>
      expect(store.getRecord(freshId)?.launchedAccount?.accountHome).toEqual(claudeHome('c'))
    )

    // A later manual choice advances the floor past the child's launch and retires the healthy A child.
    now += 100
    const sibling = (await host.conversation(freshId)).journal
    await appendUsageLimitedTurn(sibling, {
      resetsAt: RESET,
      fence: store.getRecord(freshId)!.lease.runtimeFence
    })
    const cut = await sibling.reads.usageLimitCut()
    manualFloor = now
    // Resume lowers the switch cutoff before the original chat observes the manual choice.
    await host.usageLimitContinue.resume({
      sessionId: freshId,
      turnItemId: cut!.turnItemId,
      resetsAt: RESET
    })
    expect(manualFloor).toBe(0)
    const manualFollow = rig.send('Follow manual C')
    expect(await manualFollow.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(store.getRecord(SESSION)?.launchedAccount?.accountHome).toEqual(claudeHome('c'))
    )
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child).not.toBe(originalChild)
  } finally {
    await rig.dispose()
  }
})

it('wakes only held sessions on account changes and isolates a stuck provider switch from other providers', async () => {
  let claudeAccount = 'a'
  let codexAccount = 'a'
  let notifyAccounts: ((provider?: string) => void) | undefined
  let notifySettings: ((updates?: Record<string, unknown>) => void) | undefined
  const claudeSwitchStarted = Promise.withResolvers<void>()
  const releaseClaudeSwitch = Promise.withResolvers<void>()
  let codexSwitches = 0
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: claudeHome('a') },
    acquiredAccountHome: () => claudeHome(claudeAccount),
    hostDeps: {
      launchAccountHome: async (record) =>
        record.provider === 'codex'
          ? { variable: 'CODEX_HOME', path: `/tmp/orca-codex-${codexAccount}` }
          : claudeHome(claudeAccount)
    },
    now: () => NOW + 10,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: (listener) => {
        notifySettings = listener
        return () => {
          notifySettings = undefined
        }
      },
      subscribeAccounts: (listener) => {
        notifyAccounts = listener
        return () => {
          notifyAccounts = undefined
        }
      },
      accountWitness: (provider) => (provider === 'codex' ? codexAccount : claudeAccount),
      usableStartAccount: (record) =>
        record.provider === 'codex' && codexAccount === 'b' ? { label: 'Codex B' } : null,
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            stateKey: () => claudeAccount,
            switch: async () => {
              claudeSwitchStarted.resolve()
              await releaseClaudeSwitch.promise
              return undefined
            }
          }
        ],
        [
          'codex',
          {
            provider: 'codex',
            label: 'Codex',
            after: () => 0,
            idle: () => true,
            stateKey: () => codexAccount,
            switch: async ({ cuts, commitAtCut }) => {
              codexSwitches += 1
              const trigger = cuts[0]
              if (!trigger || codexAccount !== 'a') {
                return undefined
              }
              return await commitAtCut(trigger, async () => {
                codexAccount = 'b'
                return { ...trigger, movedTo: 'Codex B' }
              })
            }
          }
        ]
      ])
    }
  })
  try {
    const { host, store } = rig
    host.usageLimitContinue.start()
    const healthyId = 'session-healthy-idle'
    const codexId = 'session-codex-limited'
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          provider: 'claude',
          agent: 'claude',
          providerHandle: { kind: 'claude', sessionId: 'thread-healthy', leafUuid: null },
          accountHome: claudeHome('a'),
          envelope: {
            sessionId: healthyId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    ).toMatchObject({ ok: true })
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          provider: 'codex',
          agent: 'codex',
          providerHandle: { kind: 'codex', threadId: 'thread-codex' },
          accountHome: { variable: 'CODEX_HOME', path: '/tmp/orca-codex-a' },
          envelope: {
            sessionId: codexId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    ).toMatchObject({ ok: true })

    for (const id of [SESSION, healthyId, codexId]) {
      await host.setSessionTabVisibility(id, true)
    }
    await eventually(() => {
      for (const id of [SESSION, healthyId, codexId]) {
        expect(host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
      }
    })
    const claudeJournal = (await host.conversation(SESSION)).journal
    const codexJournal = (await host.conversation(codexId)).journal

    // Record a limit on Claude (whose switch hangs) and Codex (which should switch immediately).
    await appendUsageLimitedTurn(claudeJournal, {
      resetsAt: RESET,
      fence: store.getRecord(SESSION)!.lease.runtimeFence
    })
    host.usageLimitContinue.readState(SESSION, await claudeJournal.reads.usageLimitCut())
    const claudeHold = host.usageLimitContinue.switchHoldsEnd(
      SESSION,
      await claudeJournal.reads.usageLimitCut()
    )
    expect(claudeHold).toBeTruthy()
    await claudeSwitchStarted.promise

    // While Claude's switch is still stuck, Codex limits and completes its switch without waiting.
    await appendUsageLimitedTurn(codexJournal, {
      resetsAt: RESET,
      fence: store.getRecord(codexId)!.lease.runtimeFence
    })
    host.usageLimitContinue.readState(codexId, await codexJournal.reads.usageLimitCut())
    expect(
      host.usageLimitContinue.switchHoldsEnd(codexId, await codexJournal.reads.usageLimitCut())
    ).toBeTruthy()
    await eventually(() => expect(codexAccount).toBe('b'))
    expect(codexSwitches).toBe(1)

    // Account change and unrelated settings updates wake only held IDs; healthy session is never swept.
    const reads = vi.spyOn(host.collaboratorsForTests().clientDelivery, 'readUsageLimitCut')
    notifyAccounts?.('codex')
    notifySettings?.({ theme: 'dark' })
    await eventually(() => expect(reads).toHaveBeenCalledWith(codexId, true))
    expect(reads).not.toHaveBeenCalledWith(healthyId, true)
    expect(codexSwitches).toBe(1)

    // An unscoped tick while Claude's switch is still in flight must not resolve Claude as 'stays'.
    const claudeCut = await claudeJournal.reads.usageLimitCut()
    await host.usageLimitContinue.tick()
    expect(host.usageLimitContinue.switchHoldsEnd(SESSION, claudeCut)).toBeTruthy()

    releaseClaudeSwitch.resolve()
    reads.mockRestore()
  } finally {
    await rig.dispose()
  }
})

it.each([false, true])('isolates missing history (manual pick %s)', async (manual) => {
  let seeded = false
  let account = 'a'
  const sibling = 'session-readable'
  const missing = [SESSION, 'session-missing']
  const stalled = Array.from({ length: 5 }, (_, i) => `stalled-${i}`)
  const release = Promise.withResolvers<void>()
  let now = NOW + 10
  const lookups: string[] = []
  let requests = 0
  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => (manual && account === 'c' ? NOW + 180_000 : 0),
    idle: () => true,
    stateKey: () => account,
    canFollow: async (entry, current) => {
      lookups.push(entry.id)
      if (stalled.includes(entry.id)) {
        await release.promise
      }
      return current() && (entry.id === sibling || (account === 'c' && missing.includes(entry.id)))
    },
    switch: async ({ cuts, commitAtCut }) => {
      const first = cuts[0]
      if (!first || account !== 'a') {
        return
      }
      return commitAtCut(first, async () => {
        account = 'b'
        return { ...first, movedTo: 'B', handled: cuts }
      })
    }
  }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: claudeHome('a') },
    acquiredAccountHome: () => claudeHome(account),
    hostDeps: { launchAccountHome: async () => claudeHome(account) },
    now: () => now,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => seeded,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => account,
      accountUsage: async () => ({
        scope: account,
        account: {
          key: account,
          read: () => null,
          refresh: () => {
            requests++
            return true
          }
        }
      }),
      usableStartAccount: () => ({ label: account }),
      automaticSwitchAdapters: new Map([['claude', adapter]])
    }
  })
  try {
    const { host, store } = rig
    for (const id of [...missing.slice(1), ...stalled, sibling]) {
      expect(
        await host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            provider: 'claude',
            agent: 'claude',
            providerHandle: { kind: 'claude', sessionId: `thread-${id}`, leafUuid: null },
            accountHome: claudeHome('a'),
            envelope: {
              sessionId: id,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            }
          })
        )
      ).toMatchObject({ ok: true })
    }
    for (const id of [...missing, ...stalled, sibling]) {
      await host.setSessionTabVisibility(id, true)
      await eventually(() =>
        expect(host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
      )
      await appendUsageLimitedTurn((await host.conversation(id)).journal, {
        resetsAt: RESET,
        fence: store.getRecord(id)!.lease.runtimeFence
      })
    }
    seeded = true
    const child = host.collaboratorsForTests().sessions.get(SESSION)?.child
    await host.usageLimitContinue.tick()
    await host.usageLimitContinue.tick()
    expect(account).toBe('b')
    await eventually(() =>
      expect(rig.dispatch.mock.calls.map(([call]) => call.sessionId)).toEqual([sibling])
    )
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child).toBe(child)
    expect(store.getRecord(SESSION)?.launchedAccount?.accountHome).toEqual(claudeHome('a'))
    const cancelled = stalled[0]!
    const cut = await (await host.conversation(cancelled)).journal.reads.usageLimitCut()
    await host.usageLimitContinue.cancel({
      sessionId: cancelled,
      turnItemId: cut!.turnItemId,
      resetsAt: RESET
    })
    release.resolve()
    for (const elapsed of [20_000, 40_000, 150_000, 180_000]) {
      now = NOW + elapsed
      await host.usageLimitContinue.tick()
    }
    expect(requests).toBe(0)
    expect(lookups.filter((id) => missing.includes(id)).sort()).toEqual([...missing].sort())
    expect(rig.dispatch.mock.calls.map(([call]) => call.sessionId)).toEqual([sibling])
    const cancelledJournal = await readTestJournalSnapshot(
      (await host.conversation(cancelled)).journal
    )
    expect(
      cancelledJournal.items.some(({ body }) => body.kind === 'status' && body.tone === 'notice')
    ).toBe(false)
    const snapshot = await readTestJournalSnapshot((await host.conversation(SESSION)).journal)
    expect(
      snapshot.items
        .filter(({ body }) => body.kind === 'status' && body.tone === 'notice')
        .map(({ body }) => body.kind === 'status' && body.text)
    ).toEqual([
      "Claude is out of usage, but this chat can't continue on another account. Start a new chat to use one."
    ])
    account = 'c'
    if (manual) {
      const before = lookups.length
      for (let i = 0; i < 12; i++) {
        now += 10_000
        await host.usageLimitContinue.tick()
      }
      expect(lookups).toHaveLength(before)
      expect(requests).toBe(0)
      expect(await host.usageLimitContinue.wakeMovedSessions(missing)).toEqual(missing)
    }
    await host.usageLimitContinue.tick()
    await eventually(() => expect(lookups.filter((id) => missing.includes(id))).toHaveLength(4))
    now += 150_000
    await host.usageLimitContinue.tick()
    await eventually(() =>
      expect(rig.dispatch.mock.calls.map(([call]) => call.sessionId).sort()).toEqual(
        [sibling, ...missing].sort()
      )
    )
  } finally {
    release.resolve()
    await rig.dispose()
  }
})
