import { timedQuota } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-cache'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { readJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { StructuredAgentSessionUsageLimitContinue } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { continuationEnvelopeOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import { endAdoptedTurn } from './external-conversation-turn-ends'
import { conversationHeardTurn } from './external-conversation-restart-cuts'
import {
  LINK,
  NOW,
  OTHER_THREAD,
  REPLY_TEXT,
  RESETS_AT,
  RESTART_ACTIVITY,
  SESSION_ID,
  THREAD,
  WORKTREE_ID
} from './external-conversation-report-continuation.test-fixture'
import { createReportContinuationRig } from './external-conversation-report-continuation-rig.test-fixture'

const usageLimitContinue = (turnItemId: string, at: number, resetsAt = RESETS_AT) =>
  usageLimitContinueMutation({
    sessionId: SESSION_ID,
    cut: { turnItemId, resetsAt },
    at,
    expectedRuntimeFence: 1
  })

const restartContinue = (workId: string, id: string) =>
  continuationEnvelopeOf(SESSION_ID, 1, { activity: RESTART_ACTIVITY, work: { id: workId } }, id)

const slackDelivery = (deliveryId: string, text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  origin: 'connector',
  connectorConversation: THREAD,
  connectorDelivery: { account: 'acct-1', conversation: THREAD, deliveryId },
  blocks: [{ type: 'text', text }]
})

const expectUsageLimitPausedEnd = (resetsAt = RESETS_AT) =>
  expect.objectContaining({
    kind: 'turn-ended',
    stopReason: 'failure',
    stateOnly: true,
    resumes: true,
    failure: expect.objectContaining({
      category: 'usage_limit',
      usageLimit: expect.objectContaining({ resetsAt })
    })
  })

describe('report turn continuation keeps its connector thread link', () => {
  let rig: ReturnType<typeof createReportContinuationRig> | null = null

  beforeEach(() => {
    rig = createReportContinuationRig()
  })

  afterEach(() => {
    rig?.cleanup()
    rig = null
  })

  it.each(['off', 'unknown reset', 'moved', 'superseded', 'unavailable'])(
    'ends an adopted Slack turn at a real limit (%s)',
    async (mode) => {
      const usageLimit = mode === 'off' ? { resetsAt: RESETS_AT } : {}
      const cut = { turnItemId: 't1', turnEndedAt: NOW, chain: 0, ...usageLimit }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only local cut eligibility and the published reset are read.
      const limit = new StructuredAgentSessionUsageLimitContinue({
        now: () => NOW + 1,
        sessions: new Map([[SESSION_ID, {}]]),
        readLoadedCut: async () => cut,
        host: {
          store: {
            hostId: 'local',
            getRecord: () => ({ provider: 'claude', location: { executionHostId: 'local' } }),
            isSessionTabVisible: () => true
          },
          usageLimitAutoContinue: { isEnabled: () => mode !== 'off' }
        }
      } as never)
      const events: unknown[] = []
      await endAdoptedTurn(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this adopted turn has already been read.
        {
          ended: { conversation: THREAD, stopReason: 'failure' },
          news: { outcome: 'failure', sessionId: SESSION_ID },
          agent: 'claude',
          current: () => true,
          workersChecked: async () => {},
          turnFor: () => ({}),
          emit: (event: unknown) => events.push(event),
          slackNotice:
            mode === 'off' || mode === 'unknown reset' ? limit.noticeAt : async () => mode
        } as never,
        () => true,
        { turnItemId: 't1', failure: agentSessionFailureFact('usageLimitReached', { usageLimit }) }
      )
      expect(events).toMatchObject([
        { adopted: true, stopReason: 'failure', failure: { category: 'usage_limit' } }
      ])
    }
  )

  async function startLocal(mode: string, runStatus: { value: string } = { value: 'dispatched' }) {
    const r = rig!
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'hello' }]
    }
    if (mode === 'event') {
      const event = { source: 'slack', event: 'message', occurredAt: NOW, conversation: THREAD }
      body.origin = 'automation-run'
      body.automationRun = {
        runId: 'run',
        trigger: 'event',
        instructionsLength: 5,
        automation: {
          id: 'auto',
          name: 'Watch',
          enabled: true,
          updatedAt: NOW,
          nextRunAt: NOW,
          dtstart: NOW,
          rrule: '',
          workspaceId: WORKTREE_ID,
          bot: { botId: 'agent-example' }
        },
        event: { ...event, source: 'slack' }
      }
      const run = {
        id: 'run',
        chatSessionId: SESSION_ID,
        resultsTo: 'thread',
        trigger: 'event',
        event
      }
      Object.assign(r.store, {
        getAutomationRunsSnapshot: () => [{ ...run, status: runStatus.value }]
      })
      r.seam().adoptRun(
        THREAD,
        { worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'antigravity', bot: LINK.bot },
        'Watch'
      )
    }
    const opener = r.admitMessage('owner', body)
    if (mode === 'mirror') {
      r.setLinks([{ ...LINK, mirror: true, mirrorChosen: true }])
      r.mirror().admitted({
        workspaceId: WORKTREE_ID,
        sessionId: SESSION_ID,
        clientMessageId: 'owner',
        body,
        joinsRunningTurn: false
      })
      await vi.waitFor(() => expect(r.link()?.mirrorPosts?.[opener.itemId]?.state).toBe('posted'))
    }
    r.startTurn(opener, NOW)
    return opener
  }

  it.each(['muted', 'blocked'])('preserves an ordinary %s mirror reply', async (mode) => {
    const r = rig!
    const opener = await startLocal('mirror')
    const blocked = mode === 'blocked'
    r.setLinks([
      {
        ...r.link()!,
        ...(blocked
          ? {
              mirrorBlocked: 'not_in_channel' as const,
              mirrorPosts: {
                [opener.itemId]: { state: 'failed' as const, at: NOW, error: 'not_in_channel' }
              }
            }
          : { muted: true as const })
      }
    ])
    await r.endTurn({
      turnItemId: 't1',
      opener,
      outcome: 'success',
      at: NOW + 1000,
      assistantText: 'answer'
    })
    if (blocked) {
      expect(r.postedThreadReplies().turnEndedEvents).toEqual([])
      r.mirror().dismiss(SESSION_ID, opener.itemId)
    }
    expect(r.postedThreadReplies().turnEndedMessages).toEqual(['answer'])
  })

  it.each(['mirror', 'event'])(
    'keeps a partial %s answer with a final usage failure',
    async (mode) => {
      const r = rig!
      const opener = await startLocal(mode)
      await r.endTurn({
        turnItemId: 't1',
        opener,
        outcome: 'failure',
        at: NOW + 1000,
        usageLimit: true,
        assistantText: 'First half https://example.test/pull/1'
      })
      expect(r.postedThreadReplies().turnEndedEvents).toMatchObject([
        {
          stopReason: 'failure',
          failure: { category: 'usage_limit' },
          lastAssistantMessage: 'First half https://example.test/pull/1'
        }
      ])
    }
  )

  it.each(
    ['mirror', 'event'].flatMap((mode) =>
      [
        'restart',
        'quit',
        'quit during read',
        'superseded',
        'manual',
        ...(mode === 'event'
          ? ['manual dispatched', 'manual completed', 'host failed', 'steered', 'steered Continue']
          : [])
      ].map((action) => ({ mode, action }))
    )
  )('settles a held $mode turn on $action', async ({ mode, action }) => {
    const r = rig!
    const runStatus = { value: 'dispatched' }
    const opener = await startLocal(mode, runStatus)
    if (action.startsWith('steered')) {
      r.admitMessage(
        'steer',
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'private' }] },
        { answeredInTurn: { turnItemId: action === 'steered' ? 't1' : 't2', via: 'steer' } }
      )
    }
    const answered = action.startsWith('manual ') || action === 'host failed'
    let notice: 'held' | 'superseded' | 'moved' | number | undefined =
      action === 'manual' ? undefined : action.startsWith('steered') ? 'moved' : 'held'
    if (answered) {
      notice = RESETS_AT
    }
    const first = Promise.withResolvers<undefined>()
    const noticeAt = async () => (action === 'quit during read' ? first.promise : notice)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the switch verdict is read.
    setStructuredAgentSessionHost({ usageLimitContinue: { noticeAt } } as never)
    try {
      await r.endTurn({
        turnItemId: 't1',
        opener,
        outcome: 'failure',
        at: NOW + 1000,
        usageLimit: true
      })
      if (notice === 'held') {
        expect(r.postedThreadReplies().turnEndedEvents).toEqual([])
      }
      if (mode === 'event' && (action === 'manual' || action === 'host failed')) {
        runStatus.value = 'dispatch_failed'
      } else if (action === 'manual completed') {
        runStatus.value = 'completed'
      }
      if (action.startsWith('quit')) {
        r.seam().flushSlackHolds()
        expect(r.postedThreadReplies().turnEndedEvents).toHaveLength(1)
        first.resolve(undefined)
        await new Promise((resolve) => setImmediate(resolve))
      } else if (action === 'superseded') {
        notice = 'superseded'
        r.statusChanged()
        await new Promise((resolve) => setImmediate(resolve))
      } else {
        if (action === 'restart') {
          r.simulateRestartAfterCut()
        }
        const c = await usageLimitContinue('t1', NOW + 1100)
        const next = r.admitMessage(c.envelope.clientOperationId, c.body, {
          origin: action.startsWith('manual') ? 'client' : 'host',
          continuesTurnItemId: c.usageLimitContinuationOfTurnItemId
        })
        r.startTurn(next, NOW + 1200)
        await r.endTurn({
          turnItemId: 't2',
          opener: next,
          outcome: 'success',
          at: NOW + 1500,
          assistantText: 'answer'
        })
      }
      if (action === 'steered Continue') {
        expect(r.postedThreadReplies().turnEndedMessages).toEqual([])
      }
      const ok = { stopReason: 'success', lastAssistantMessage: 'answer' }
      const fail = { stopReason: 'failure', failure: { category: 'usage_limit' } }
      expect(r.postedThreadReplies().turnEndedEvents).toMatchObject(
        answered
          ? [{ stopReason: 'failure', resumes: true }, ok]
          : [action === 'restart' ? ok : fail]
      )
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  const outcomes = [
    // Outcome, final notice, owed reply, worker report
    ['moved', 'moved', 'answer', 'answer'],
    ['held then moved', 'moved', 'answer', 'answer'],
    ['held then reset', RESETS_AT, 'pause', 'pause'],
    ['held then ended', undefined, 'outbox', 'failure'],
    ['held then stopped', 'held', 'outbox', 'failure'],
    ['held then replaced', 'superseded', 'silent', 'silent'],
    ['read failed', undefined, 'silent', 'failure']
  ] as const
  it.each([
    ...outcomes.flatMap(([mode, final, reply, report]) => [
      { mode, final, owed: true, expected: reply },
      { mode, final, owed: false, expected: report }
    ]),
    { mode: 'held across restart', final: 'moved', owed: true, expected: 'answer' }
  ] as const)('$mode with owed reply $owed', async ({ mode, final, owed, expected }) => {
    const r = rig!
    let notice: 'held' | 'moved' | 'superseded' | number | undefined =
      mode === 'moved' ? 'moved' : 'held'
    try {
      const opener = owed
        ? r.admitMessage('ask', slackDelivery('d1', 'hello'))
        : r.admitMessage('msg-worker-done', r.buildRealWorkerDoneBody())
      r.startTurn(opener, NOW)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the notice for this cut is read.
      setStructuredAgentSessionHost({
        usageLimitContinue: {
          noticeAt: async () => {
            if (mode === 'read failed') {
              throw new Error('unavailable')
            }
            return notice
          }
        }
      } as never)
      await r.endTurn({
        turnItemId: 't1',
        opener,
        outcome: 'failure',
        at: NOW + 1000,
        usageLimit: true
      })
      const flush = () => new Promise((resolve) => setImmediate(resolve))
      if (mode === 'held across restart') {
        r.simulateRestartAfterCut()
        await r.recover()
      }
      await flush()
      const failures = () => r.postedThreadReplies().turnEndedEvents.filter((e) => e.failure)
      const rows = () => readJournalConnectorReplies(r.journalDb).map((row) => row.fill)
      expect(rows()).toEqual(owed ? [undefined] : [])
      if (mode.startsWith('held')) {
        expect(r.postedThreadReplies().turnEndedEvents).toEqual([])
        notice = final
        if (mode.startsWith('held then') && final !== RESETS_AT) {
          r.setDisposition('ended', 't1')
        }
        r.statusChanged()
        await flush()
        r.statusChanged()
        await flush()
      }
      if (expected === 'pause') {
        expect(failures()).toEqual([expectUsageLimitPausedEnd()])
      } else if (expected === 'failure') {
        expect(r.postedThreadReplies().turnEndedEvents).toMatchObject([
          { stopReason: 'failure', failure: { category: 'usage_limit' } }
        ])
        expect(failures()[0].paused).toBeUndefined()
      } else {
        expect(failures()).toEqual([])
        if (expected === 'outbox') {
          await r.recover()
          expect(rows()).toMatchObject([
            { outcome: 'failed', failure: { category: 'usage_limit' } }
          ])
        }
        if (expected === 'answer') {
          const c = await usageLimitContinue('t1', NOW + 1100)
          const next = r.admitMessage(c.envelope.clientOperationId, c.body)
          setStructuredAgentSessionHost(null)
          r.startTurn(next, NOW + 1200)
          await r.endTurn({
            turnItemId: 't2',
            opener: next,
            outcome: 'success',
            at: NOW + 1500,
            assistantText: 'Done.'
          })
          expect(failures()).toEqual([])
          if (owed) {
            expect(r.postedThreadReplies().outboxAnswers).toEqual([
              { deliveryId: 'd1', outcome: 'answered', prose: 'Done.' }
            ])
          } else {
            expect(r.postedThreadReplies().turnEndedMessages).toEqual(['Done.'])
          }
        }
      }
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  const waits = ['restart', 'signed out', 'missing failure', 'reset after refusal', 'read error']
  it.each(waits)('ends the Slack wait after a %s', async (mode) => {
    const r = rig!
    const decision = Promise.withResolvers<number | undefined>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deferred notice is read.
    setStructuredAgentSessionHost({
      usageLimitContinue: { noticeAt: () => decision.promise }
    } as never)
    try {
      const opener = r.admitMessage('ask', slackDelivery('d1', 'hello'))
      r.startTurn(opener, NOW)
      await r.endTurn({
        turnItemId: 't1',
        opener,
        outcome: 'failure',
        at: NOW + 1000,
        usageLimit: true
      })
      expect(r.postedThreadReplies().turnEndedEvents).toEqual([])
      if (mode !== 'read error') {
        if (mode !== 'restart') {
          // A refused Continue replaces the stored failure but keeps the usage-limit cut.
          r.journalDb
            .prepare('UPDATE journal_connector_replies SET failure_json = ? WHERE cut_kind = ?')
            .run(
              mode === 'missing failure' ? null : JSON.stringify({ category: 'signed_out' }),
              'usage_limit'
            )
        }
        r.simulateRestartAfterCut()
        await r.recover()
        decision.resolve(mode === 'signed out' ? undefined : RESETS_AT)
      } else {
        decision.reject(new Error('read failed'))
      }
      await new Promise((resolve) => setImmediate(resolve))
      const { turnEndedEvents } = r.postedThreadReplies()
      expect(turnEndedEvents).toEqual([
        mode !== 'signed out' && mode !== 'read error'
          ? expectUsageLimitPausedEnd()
          : expect.objectContaining({
              stateOnly: true,
              stopReason: mode === 'read error' ? null : 'failure'
            })
      ])
      if (mode === 'read error') {
        expect(turnEndedEvents[0].failure).toBeUndefined()
      }
      if (mode === 'signed out') {
        expect(turnEndedEvents[0].failure).toEqual({ category: 'signed_out' })
        expect(turnEndedEvents[0].resumes).toBeUndefined()
      }
    } finally {
      decision.resolve(RESETS_AT)
      setStructuredAgentSessionHost(null)
    }
  })

  it.each(
    ['antigravity', 'codex', 'claude'].flatMap((provider) =>
      [
        'quota',
        ...(provider === 'antigravity' ? ['all spent'] : []),
        'signed-out',
        'signed-out last',
        'mixed',
        ...(provider === 'claude' ? ['no-plan'] : [])
      ].map((reason) => ({ provider, reason }))
    )
  )(
    'keeps the Slack reply when the second $provider account fails ($reason)',
    async ({ provider, reason }) => {
      const r = rig!
      const scheduled = provider === 'antigravity' && reason === 'quota'
      const spent = reason === 'all spent'
      const signedOut = reason !== 'quota' && !spent
      const last = reason === 'signed-out last'
      const onward = signedOut || provider === 'antigravity'
      const cut = {
        turnItemId: onward ? 'a' : 'b',
        resetsAt: RESETS_AT,
        chain: onward ? 0 : 1,
        turnEndedAt: NOW + 1300,
        signedOut: onward
          ? {
              ...(signedOut ? {} : { cause: 'quota' as const }),
              ...(spent ? { fence: 2, resetsAt: RESETS_AT + 5000 } : {}),
              at: NOW + 1300,
              turnItemId: 'b'
            }
          : undefined
      }
      let walking = true
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supply the loaded journal cut and the switch in progress.
      const deps = {
        now: () => NOW + 1400,
        sessions: new Map([[SESSION_ID, {}]]),
        readLoadedCut: async () => cut,
        host: {
          adapter: {
            usageLimitWork: () => (scheduled ? { command: false, schedule: true } : undefined)
          },
          store: {
            hostId: 'local',
            getRecord: () => ({
              provider,
              launchedAccount: walking ? undefined : { accountId: 'b', fence: 2 },
              location: { executionHostId: 'local' }
            }),
            isSessionTabVisible: () => true
          },
          usageLimitAutoContinue: {
            isEnabled: () => true,
            isWorkspaceAsleep: () => false,
            launchAccountId: () => 'b',
            automaticSwitchAdapters: new Map([
              ['antigravity', { isSignedOutContinueBlocked: () => scheduled }]
            ])
          }
        },
        accountSwitch: {
          bind: () => {},
          active: () => false,
          holdsEnd: () => 'quiet',
          awaitSwitch: async (_id: string, turn: string) =>
            !walking || (last && turn === 'b') ? 'stays' : 'moved'
        }
      } as never
      const limit = new StructuredAgentSessionUsageLimitContinue(deps)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam asks only for the usage limit decision.
      setStructuredAgentSessionHost({ usageLimitContinue: limit } as never)
      try {
        const a = r.admitMessage('ask', slackDelivery('d1', 'hello'))
        r.startTurn(a, NOW)
        await r.endTurn({
          turnItemId: 'a',
          opener: a,
          at: NOW + 1000,
          outcome: 'failure',
          usageLimit: true
        })
        const first = await usageLimitContinue('a', NOW + 1100)
        const b = r.admitMessage(first.envelope.clientOperationId, first.body)
        r.startTurn(b, NOW + 1200)
        if (scheduled) {
          expect(limit.switchHoldsEnd(SESSION_ID, cut)).toBe(false)
          expect(await limit.disposition(SESSION_ID, 'a')).toBe('pending')
        }
        const pending = await limit.pendingReplyTurn(SESSION_ID, 'b')
        expect(pending).toBe(cut.turnItemId)
        r.setDisposition('pending', pending)
        const ended = r.endTurn({
          turnItemId: 'b',
          opener: b,
          at: NOW + 1300,
          outcome: 'failure',
          usageLimit: !signedOut,
          failure:
            reason === 'no-plan'
              ? agentSessionFailureFact('providerResponseFailed', { noSubscription: true })
              : signedOut
                ? agentSessionFailureFact('notSignedIn')
                : undefined
        })
        if (last) {
          await ended
          const replies = () => readJournalConnectorReplies(r.journalDb).map((row) => row.fill)
          expect(replies()).toEqual([undefined])
          r.setDisposition('ended')
          await r.recover()
          await r.recover()
          expect(replies()).toMatchObject([
            { outcome: 'failed', failure: { category: 'signed_out' } }
          ])
          return
        }
        if (onward) {
          await ended
        }
        if (spent) {
          walking = false
          expect(await limit.pendingReplyTurn(SESSION_ID, 'a')).toBe('a')
          expect(await limit.pendingReplyTurn(SESSION_ID, 'b')).toBe('a')
          expect(await limit.noticeAt(SESSION_ID, 'b')).toBe(RESETS_AT + 5000)
          r.simulateRestartAfterCut()
          await r.recover()
          await new Promise((resolve) => setImmediate(resolve))
          expect(r.postedThreadReplies().turnEndedEvents).toMatchObject([
            { resumes: true, failure: { usageLimit: { resetsAt: RESETS_AT + 5000 } } }
          ])
        }
        let next = await usageLimitContinueMutation({
          sessionId: SESSION_ID,
          cut: timedQuota(deps, SESSION_ID, cut),
          at: NOW + 1400,
          expectedRuntimeFence: 1
        })
        await ended
        if (!spent) {
          expect(r.postedThreadReplies().turnEndedEvents.map((event) => event.stopReason)).toEqual([
            null,
            null
          ])
        }
        expect(next.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d1'])
        if (reason === 'mixed') {
          r.admitMessage(next.envelope.clientOperationId, next.body, {
            rejection:
              provider === 'antigravity'
                ? agentSessionFailureFact('modelUnavailable', { modelConfirmedGone: true })
                : { kind: 'notSignedIn' }
          })
          r.simulateRestartAfterCut()
          await r.recover()
          next = await usageLimitContinue('a', NOW + 1450)
          expect(next.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d1'])
        }
        const c = r.admitMessage(next.envelope.clientOperationId, next.body)
        r.startTurn(c, NOW + 1500)
        await r.endTurn({
          turnItemId: 'c',
          opener: c,
          at: NOW + 1600,
          outcome: 'success',
          assistantText: 'Done.'
        })
        expect(r.postedThreadReplies().outboxAnswers).toEqual([
          { deliveryId: 'd1', outcome: 'answered', prose: 'Done.' }
        ])
      } finally {
        setStructuredAgentSessionHost(null)
      }
    }
  )

  it('case (c): Slack-message turn cut by usage limit or restart still posts once (no double post)', async () => {
    const r = rig!
    const opener1 = r.admitMessage('msg-delivery-1', slackDelivery('d-1', 'check PR #123'))
    r.startTurn(opener1, NOW)
    await r.endTurn({
      turnItemId: 'item:turn-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    const cont1 = await usageLimitContinue('item:turn-1', RESETS_AT + 1_000)
    expect(cont1.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d-1'])
    expect(cont1.body.connectorClaim?.reportConversation).toBeUndefined()

    const opener2 = r.admitMessage(cont1.envelope.clientOperationId, cont1.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 5_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().outboxAnswers).toEqual([
      { deliveryId: 'd-1', outcome: 'answered', prose: REPLY_TEXT }
    ])
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expectUsageLimitPausedEnd(),
      expect.objectContaining({ kind: 'turn-ended', stopReason: 'success', stateOnly: true })
    ])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])

    const opener3 = r.admitMessage(
      'msg-delivery-restart',
      slackDelivery('d-restart', 'check again')
    )
    r.startTurn(opener3, RESETS_AT + 10_000)
    r.simulateRestartAfterCut({
      turnItemId: 'item:turn-restart-1',
      turnId: 'provider-turn-restart-1',
      opener: opener3,
      at: RESETS_AT + 11_000
    })
    const cont2 = await restartContinue('provider-turn-restart-1', 'msg-restart-continue-delivery')
    expect(cont2.body.connectorClaim?.origin.map((s) => s.deliveryId)).toEqual(['d-restart'])
    expect(cont2.body.connectorClaim?.reportConversation).toBeUndefined()

    const opener4 = r.admitMessage(cont2.envelope.clientOperationId, cont2.body)
    expect(r.startTurn(opener4, RESETS_AT + 15_000)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-restart-2',
      opener: opener4,
      outcome: 'success',
      at: RESETS_AT + 18_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().outboxAnswers).toEqual([
      { deliveryId: 'd-1', outcome: 'answered', prose: REPLY_TEXT },
      { deliveryId: 'd-restart', outcome: 'answered', prose: REPLY_TEXT }
    ])
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([
      expect.objectContaining({ kind: 'turn-ended', stopReason: 'success', stateOnly: true })
    ])
    expect(r.postedThreadReplies().turnEndedMessages).toEqual([])
  })

  it('case (e): cut report turn stays in Orca when unlinked, relinked to another thread, or linked to home chat', async () => {
    const r = rig!
    const opener1 = r.admitMessage('msg-worker-done', r.buildRealWorkerDoneBody())
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    r.setLinks([])
    expect(
      (await usageLimitContinue('item:turn-1', RESETS_AT + 1_000)).body.connectorClaim
    ).toBeUndefined()

    r.setLinks([{ ...LINK, bot: { kind: 'bot-chat', botId: 'agent-example' } }])
    expect(
      (await usageLimitContinue('item:turn-1', RESETS_AT + 2_000)).body.connectorClaim
    ).toBeUndefined()

    r.setLinks([{ ...LINK }])
    const contClaimed = await usageLimitContinue('item:turn-1', RESETS_AT + 3_000)
    expect(contClaimed.body.connectorClaim?.reportConversation).toEqual(THREAD)

    const opener2 = r.admitMessage(contClaimed.envelope.clientOperationId, contClaimed.body)
    expect(r.startTurn(opener2, RESETS_AT + 4_000)).toBe(true)
    r.setLinks([{ ...LINK, ...OTHER_THREAD }])
    await r.endTurn({
      turnItemId: 'item:turn-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 6_000,
      assistantText: REPLY_TEXT
    })

    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])
    expect(
      conversationHeardTurn(
        {
          link: { ...LINK, ...OTHER_THREAD },
          workspace: { worktreeId: WORKTREE_ID, sshHostId: null }
        },
        opener2
      )
    ).toBe(false)
  })

  it('ordering invariant: unlink or relink during final await (workers.check) before emit keeps reply in Orca', async () => {
    const r = rig!
    const reportBody = r.buildRealWorkerDoneBody()
    const opener1 = r.admitMessage('msg-worker-done-race', reportBody)
    expect(r.startTurn(opener1, NOW)).toBe(true)
    await r.endTurn({
      turnItemId: 'item:turn-race-1',
      opener: opener1,
      outcome: 'failure',
      at: NOW + 1_000,
      usageLimit: true
    })

    const cont = await usageLimitContinue('item:turn-race-1', RESETS_AT + 1_000)
    expect(cont.body.connectorClaim?.reportConversation).toEqual(THREAD)

    const opener2 = r.admitMessage(cont.envelope.clientOperationId, cont.body)
    expect(r.startTurn(opener2, RESETS_AT + 2_000)).toBe(true)
    // Unlink during workers.check() — the final await right before emit.
    r.onNextWorkersRead(() => r.setLinks([]))
    await r.endTurn({
      turnItemId: 'item:turn-race-2',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 5_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])

    // Unlink or relink during workers.check() on a usage-limit cut of a report turn keeps the status in Orca too.
    r.setLinks([{ ...LINK }])
    const openerCutRace = r.admitMessage('msg-worker-done-cut-race', reportBody)
    expect(r.startTurn(openerCutRace, RESETS_AT + 5_500)).toBe(true)
    r.onNextWorkersRead(() => r.setLinks([]))
    await r.endTurn({
      turnItemId: 'item:turn-cut-race',
      opener: openerCutRace,
      outcome: 'failure',
      at: RESETS_AT + 5_800,
      usageLimit: true
    })
    r.setLinks([{ ...LINK }])
    expect(r.startTurn(openerCutRace, RESETS_AT + 5_850)).toBe(true)
    r.onNextWorkersRead(() => r.setLinks([{ ...LINK, ...OTHER_THREAD }]))
    await r.endTurn({
      turnItemId: 'item:turn-cut-race-relink',
      opener: openerCutRace,
      outcome: 'failure',
      at: RESETS_AT + 5_900,
      usageLimit: true
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])

    // Relink A -> B before turn-end captures `linked`, then back B -> A during workers.check():
    // stale captured destination B must still be rejected.
    r.setLinks([{ ...LINK }])
    expect(r.startTurn(opener2, RESETS_AT + 6_000)).toBe(true)
    r.setLinks([{ ...LINK, ...OTHER_THREAD }])
    r.onNextWorkersRead(() => r.setLinks([{ ...LINK }]))
    await r.endTurn({
      turnItemId: 'item:turn-race-3',
      opener: opener2,
      outcome: 'success',
      at: RESETS_AT + 9_000,
      assistantText: REPLY_TEXT
    })
    expect(r.postedThreadReplies().turnEndedEvents).toEqual([expectUsageLimitPausedEnd()])
  })
})
