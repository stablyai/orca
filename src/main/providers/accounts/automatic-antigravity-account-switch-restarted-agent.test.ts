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
import {
  recordTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests
} from '../../pty/pane/terminal-pane-account-registry'
import { createAntigravityAutomaticTerminalAdapter } from '../../runtime/session-lifecycle/projection/automatic-terminal-adapters'
import { createPersistedPaneAccountOps } from '../../runtime/terminal/identity/terminal-pane-account-match'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  PANE_KEY
} from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { RESET } from './automatic-antigravity-account-switch.test-fixture'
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

it('never marks a healthy terminal account across all six unverified states, and marks only matching conversations', () => {
  const tos =
    'PERMISSION_DENIED (code 403): Antigravity is disabled in this account for violation of Terms of Service.'
  const runCase = (opts: {
    note: { account: string; conversationId: string | null } | null
    record: { accountId: string; sessionId?: string } | null
    reattached?: boolean
    restarted?: { account: string; sessionId: string }
    refusedConv: string
  }) => {
    resetTerminalPaneAccountRegistryForTests()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'b',
      accounts: [
        { id: 'a', email: 'a@example.invalid' },
        { id: 'b', email: 'b@example.invalid' }
      ]
    })
    const pty = { ...makePty('pty-1'), incarnationId: 'inc-1' }
    const ptysById = new Map([[pty.ptyId, pty]])
    const persistedPaneAccounts = createPersistedPaneAccountOps(
      ptysById,
      (p) => ({ paneKey: p?.ptyId === pty.ptyId ? PANE_KEY : null }),
      { getHydratedLaunchTokenHashForPaneKey: () => undefined }
    )
    const rt = makeMockRuntime(pty, {
      ptysById,
      isReattachedPty: () => Boolean(opts.reattached),
      getPtyRecordForPaneKey: (k) => (k === PANE_KEY ? pty : undefined),
      paneOfPty: (p) => ({ paneKey: p?.ptyId === pty.ptyId ? PANE_KEY : null }),
      agyTerminalOf: () => ({
        pty,
        session: { key: 'conversation_id', id: opts.refusedConv }
      }),
      persistedPaneAccounts
    })
    const terminal = createAntigravityAutomaticTerminalAdapter(rt)
    if (opts.restarted) {
      terminal.noteRestarted?.(pty.ptyId, opts.restarted.account, {
        previousPtyId: 'pty-0',
        session: { key: 'conversation_id', id: opts.restarted.sessionId }
      })
    } else {
      if (opts.note) {
        rt.agyTerminalNotes.set(pty.ptyId, { ...opts.note, exit: () => {} })
      }
      if (opts.record) {
        recordTerminalPaneAccount(pty.ptyId, {
          provider: 'antigravity',
          paneKey: PANE_KEY,
          incarnationId: pty.incarnationId!,
          accountId: opts.record.accountId,
          ...(opts.record.sessionId ? { sessionId: opts.record.sessionId } : {})
        })
      }
    }
    const adapter = {
      provider: 'antigravity',
      label: 'Antigravity',
      terminal
    } as unknown as AutomaticSwitchAdapter
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => false,
      adapters: () => new Map([['antigravity', adapter]]),
      paneMover: () => {
        throw new Error('unexpected paneMover')
      },
      hostLaunchHome: async () => null,
      readHookRow: () => null,
      phaseOf: () => 'done',
      readCooldowns: () => undefined,
      now: () => NOW
    })
    trigger.observe(
      movedToDone(),
      makeRow({
        agentType: 'antigravity',
        providerSession: { key: 'conversation_id', id: opts.refusedConv },
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: NOW,
          failure: { error: 'error', message: tos }
        }
      })
    )
    const result = {
      a: AGY_HOST_SELECTION.isSuspended('a'),
      b: AGY_HOST_SELECTION.isSuspended('b')
    }
    rt.agyTerminalNotes.get(pty.ptyId)?.exit()
    return result
  }

  try {
    // All 6 states from the review table: healthy account A must never be marked.
    expect(
      runCase({
        note: { account: 'a', conversationId: null },
        record: { accountId: 'a' },
        refusedConv: 'conv-2'
      })
    ).toEqual({ a: false, b: false })
    expect(runCase({ note: null, record: { accountId: 'a' }, refusedConv: 'conv-2' })).toEqual({
      a: false,
      b: false
    })
    expect(
      runCase({ note: null, record: { accountId: 'a' }, reattached: true, refusedConv: 'conv-2' })
    ).toEqual({ a: false, b: false })
    expect(
      runCase({
        note: { account: 'a', conversationId: null },
        record: { accountId: 'a', sessionId: 'conv-1' },
        refusedConv: 'conv-2'
      })
    ).toEqual({ a: false, b: false })
    expect(
      runCase({
        note: null,
        record: { accountId: 'a', sessionId: 'conv-1' },
        refusedConv: 'conv-2'
      })
    ).toEqual({ a: false, b: false })
    expect(runCase({ note: null, record: null, refusedConv: 'conv-2' })).toEqual({
      a: false,
      b: false
    })
    // Matching recorded conversation via automatic restart or persisted record after reattach marks B.
    expect(
      runCase({
        note: null,
        record: null,
        restarted: { account: 'b', sessionId: 'conv-b' },
        refusedConv: 'conv-b'
      })
    ).toEqual({ a: false, b: true })
    expect(
      runCase({
        note: null,
        record: { accountId: 'b', sessionId: 'conv-b' },
        reattached: true,
        refusedConv: 'conv-b'
      })
    ).toEqual({ a: false, b: true })
  } finally {
    resetTerminalPaneAccountRegistryForTests()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('still reports no-other-account when moving on again with no marks and one paused backup', async () => {
  const h = await createAgyHarness({ selectedAccountId: 'a' })
  h.settings().pausedAccounts = { antigravity: ['c'] }
  const cutA = await h.makeCut('chat-onward-paused', 'a', AGY_MODEL)
  expect(await h.runSwitch([cutA])).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
  const onwardB = {
    ...cutA,
    onward: {
      accountId: 'b',
      signedOutAt: NOW + 1_000,
      cause: 'quota' as const,
      resetsAt: RESET
    }
  }
  expect(await h.runSwitch([onwardB], NOW + 2_000)).toMatchObject({
    reasons: [expect.objectContaining({ reason: 'no-other-account' })]
  })
  expect(h.vault().selectedAccountId).toBe('b')
})
