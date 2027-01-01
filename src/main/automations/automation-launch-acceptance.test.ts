import { rebuildBotRunSend } from './observation/runtime-bot-run-observer'
// A run's launch counts as taken the moment its agent has the prompt: the chat's journal admitted it,
// or its terminal started. A send its limit outran is never admitted after the run already failed.
import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import spanish from '../../../mobile/src/i18n/locales/es.json'
import { createOrcaI18n, type OrcaI18n } from '#shared/i18n/orca-i18n-instance'
import { AutomationService } from './automation-service'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import {
  bot,
  failThenWake,
  hold,
  holdBotRunRead,
  restartBotRun,
  reusedChatHost,
  reusedChatService,
  storeWith
} from './automation-launch.test-fixture'

import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { CLAUDE_SESSION, openRunJournal } from '../bots/runs/bot-run-background-work.test-fixture'
import { watchBotTurnEnds, type BotRunSend } from '../bots/runs/bot-run-turn-watch'
import { deliverBotRunResult, type BotRunDeliveryDependencies } from '../bots/runs/bot-run-results'
import { createBotAutomationDispatcher, type BotAutomationSessions } from './bot-automation-launch'
import { automationRunOperationId } from './launch/automation-run-operation'
import { watchAndDeliverBotRun } from './bot-run-watch-delivery'
import type { LimitContinuationHost } from './observation/limit-continuation'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))
// A group room run's one turn, the member session the automation names.
vi.mock('../bots/groups/bot-group-turn-reservation', () => ({
  reserveGroupTurns: async (
    ...[, , , , botIds]: [unknown, unknown, unknown, unknown, string[]]
  ) => ({
    turns: [
      {
        sessionId: 'bot-group-member-1',
        botId: botIds[0],
        botName: 'Reviewer',
        operationId: 'group-turn-1'
      }
    ],
    contexts: []
  })
}))
// The terminal test runs the runtime wiring with its runtime-only parts stubbed.
vi.mock('./bot-automation-service-wiring', () => ({
  bindBotAutomations: () => {},
  botAutomationServiceOptions: () => ({})
}))
vi.mock('./terminal-retention/runtime-run-terminal-retention', () => ({
  createRuntimeRunTerminalRetention: () => ({ sweep: async () => {}, drain: async () => {} })
}))
vi.mock('./observation/runtime-terminal-run-observer', () => ({
  AGENT_HOOKS_REVIEW_BLOCKED_ERROR: 'hooks-review-blocked',
  createRuntimeAutomationRunTerminalObserver: () => ({
    resolveRunTerminal: () => null,
    observeCompletion: () => new Promise(() => {})
  })
}))

// The phone formatter belongs to a separate TypeScript project.
const { automationRunErrorText } = await vi.importActual<{
  automationRunErrorText: (run: AutomationRun, t: OrcaI18n['translate']) => string | null
}>('../../../mobile/src/automations/automation-run-presentation')

import type { QueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { hostTestSendParams } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
async function quittingBotRuns(
  runsIn: 'chat' | 'new' = 'chat',
  waitForReset = false,
  rig?: QueuedMessageTestRig,
  once = false
) {
  const sessionId = 'home-chat'
  const { store, automation } = await storeWith({
    ...EVENT_ONLY_SCHEDULE,
    ...(once ? { once: {} } : {}),
    on: [{ id: 'ci', source: 'github', event: 'ci_finished', subject: 'o/r#1' }],
    bot: { botId: bot.id, runsIn, resultsTo: { channel: 'C0EXAMPLE' } }
  })
  const journal = openRunJournal(sessionId, 'claude', Date.now)
  const completionListeners = new Set<(event: AgentSessionTurnCompletionEvent) => void>()
  const journalListeners = new Set<(event: AgentSessionSubscribeEvent) => void>()
  let continuation: AgentJournalSubmission | null = null
  const limits = {
    awaitLimitSwitch: async () => 'stays',
    disposition: async () => (continuation ? 'ended' : 'pending'),
    onDispositionChange: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the follower calls only these three limit methods
  const usageLimitContinue = limits as unknown as LimitContinuationHost['usageLimitContinue']
  const host: Parameters<typeof watchBotTurnEnds>[0] & LimitContinuationHost = {
    usageLimitContinue,
    subscribeTurnCompletions: ({ emit }) => {
      completionListeners.add(emit)
      return () => completionListeners.delete(emit)
    },
    subscribe: async ({ emit }) => {
      journalListeners.add(emit)
      return () => journalListeners.delete(emit)
    },
    currentWork: async () => null,
    journalReads: async () => ({ ...journal.reads, turnContinuation: async () => continuation })
  }
  const sends: BotRunSend[] = []
  const enqueue: BotAutomationSessions['sendToChat'] = async (_bot, _home, text, fields) => {
    assert(fields?.messageId)
    if (rig) {
      const params = hostTestSendParams(text, fields.messageId)
      const envelope = rig.envelope({ body: params.body }, 'agentSession.send', fields.messageId)
      const result = await rig.host.send({ callerKey: 'client-1' }, { envelope, body: params.body })
      assert(result.ok)
      await vi.waitFor(() => expect(rig.dispatch.mock.calls.length).toBe(1))
      const send = {
        sessionId,
        clientMessageId: fields.messageId,
        fingerprint: (await rig.submission(fields.messageId))!.payloadFingerprint
      }
      sends.push(send)
      return send
    }
    const send = sends.length
      ? journal.queuePrompt(fields.messageId, text)
      : journal.admitPrompt(fields.messageId, text, 'user-1')
    sends.push(send)
    if (sends.length === 1) {
      turn('running')
    }
    return send
  }
  const identity = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'turn-1')
  function turn(
    state: AgentJournalTurnLifecycle['state'],
    outcome: 'success' | 'failure' = 'success',
    send = sends[0],
    turnId = 'turn-1'
  ) {
    journal.writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnId), {
      kind: 'turn',
      turnId,
      userItemId: agentJournalSubmissionKey(send.clientMessageId),
      state,
      ...(state === 'completed' ? { outcome } : {})
    })
    for (const emit of journalListeners) {
      emit({
        type: 'batch',
        sessionId,
        batch: { cursor: journal.cursor(), items: [], removedItemIds: [], submissions: [] },
        queuedMessages: []
      })
    }
  }
  const firstPost = Promise.withResolvers<boolean>()
  const posted: string[] = []
  const alerts: string[] = []
  const notes: unknown[] = []
  const runNotes: string[] = []
  const delivery: { signedOut: boolean; localPost?: Promise<null>; runNote?: Promise<void> } = {
    signedOut: false
  }
  const deps: BotRunDeliveryDependencies = {
    sendToChat: async () => {},
    noteToChat: async (_bot, _home, note) => {
      notes.push(note)
    },
    noteToRun: async (_session, _id, note) => {
      runNotes.push(note)
      await delivery.runNote
    },
    postToLocalPlace: async () => (await delivery.localPost) ?? null,
    homeOf: () => 'owner',
    cloudSignedOut: () => delivery.signedOut,
    turnForOf: async () => 'owner',
    replyInThread: () => null,
    postAsBot: async (_bot, body) => {
      posted.push(body.text)
      return posted.length > 1 || (await firstPost.promise)
        ? { ok: true, value: {} }
        : { ok: false, status: null, error: null, retryAfterMs: null }
    },
    notify: (notice) => alerts.push(notice.title)
  }
  const sessions: BotAutomationSessions = {
    sendToChat: enqueue,
    sendToBotChat: (bot, _, text, fields) => enqueue(bot, 'owner', text, fields),
    sendToSession: (bot, _, text, fields) => enqueue(bot, 'owner', text, fields),
    startConversation: (bot, { text, run }) => enqueue(bot, 'owner', text, run),
    homeOf: () => 'owner',
    release: async () => {}
  }
  const watch = () =>
    watchBotTurnEnds(rig?.host ?? host, {
      waitForBackgroundWork: true,
      followsLimit: rig?.host ?? (waitForReset ? host : undefined)
    })
  const results = {
    watch: async () => watch(),
    deliver: (result: Parameters<typeof deliverBotRunResult>[1]) =>
      deliverBotRunResult(deps, result),
    couldNotStart: () => {}
  }
  const options = {
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    ),
    terminalObserver: {
      resolveRunTerminal: (run: AutomationRun) => run.chatSessionId,
      observeCompletion: async (
        _handle: string,
        { signal, run }: { signal: AbortSignal; run?: AutomationRun }
      ) => {
        assert(run)
        return watchAndDeliverBotRun({
          automation,
          run,
          bot,
          sessions,
          results,
          signal,
          runsIn,
          resultsTo: { channel: 'C0EXAMPLE' },
          ownsConversation: false,
          turns: watch(),
          send: rig
            ? (await rebuildBotRunSend(
                rig.host,
                sessionId,
                automationRunOperationId(run, 'run-message'),
                signal
              ))!
            : sends.find(
                (send) => send.clientMessageId === automationRunOperationId(run, 'run-message')
              )!
        })
      }
    }
  }
  const first = new AutomationService(store, options)
  const second = new AutomationService(store, options)
  if (once) {
    second.once = { expire: async () => {}, remove: async (id) => store.deleteAutomation(id) }
  }
  return {
    first,
    second,
    posted,
    alerts,
    notes,
    runNotes,
    delivery,
    firstPost,
    holdNextRead: (release: Promise<void>) => holdBotRunRead(journal.reads, release),
    watchRestart: async (running: boolean) => {
      const hour = 60 * 60 * 1000
      const send = journal.admitPrompt('cut', 'Original prompt', 'user-cut')
      const firstDeadline = Date.now() + 6 * hour
      turn('interrupted', 'failure', send)
      await vi.advanceTimersByTimeAsync(hour)
      const resumed = journal.queuePrompt('resume', 'Continue')
      await vi.advanceTimersByTimeAsync(hour)
      journal.handOverPrompt(resumed.clientMessageId)
      journal.acceptPrompt(resumed.clientMessageId, 'user-resume')
      continuation = (await journal.reads.submission(resumed.clientMessageId)) ?? null
      assert(continuation)
      expect(continuation.handedOverAt).toBe(Date.now())
      if (running) {
        turn('running', 'success', resumed, 'continued-turn')
      }
      const turns = watchBotTurnEnds(host, { followsLimit: host })
      return {
        done: turns.next(send, firstDeadline),
        finish: () => turn('completed', 'success', resumed, 'continued-turn'),
        dispose: turns.dispose
      }
    },
    watchWithoutDeadline: async () => {
      const turns = watchBotTurnEnds(host)
      try {
        return await turns.next(sends[0])
      } finally {
        turns.dispose()
      }
    },
    addLaterTurns: () => {
      for (let i = 0; i < 10; i++) {
        const turnId = `later-${i}`
        const later = claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnId)
        journal.writeItem(later, {
          kind: 'turn',
          turnId,
          state: 'completed',
          outcome: 'success',
          ...(i === 9 ? { originTurnItemId: agentJournalItemKey(identity) } : {})
        })
        journal.writeItem(
          { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: `answer-${turnId}` },
          { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `Answer ${i}` }] },
          { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(later) } }
        )
      }
      turn('unverifiable')
    },
    turn,
    continueWithUnprovenTurn: async () => {
      const send = journal.admitPrompt('continue', 'Continue', 'user-continue')
      const submitted = await journal.reads.submission(send.clientMessageId)
      assert(submitted)
      continuation = submitted
      turn('unverifiable', 'success', send, 'turn-2')
    },
    startRun: async () => {
      const run = await first.runNow(automation.id)
      await first.runInAutomationLane(automation.id, async () => {})
      return () => store.listAutomationRuns(automation.id).find((saved) => saved.id === run.id)!
    },
    startEvent: () =>
      first.runForEvent(automation.id, {
        triggerId: 'ci',
        source: 'github',
        event: 'ci_finished',
        subject: 'o/r#1',
        key: 'queued',
        occurredAt: Date.now()
      }),
    runs: () => store.listAutomationRuns(automation.id),
    hasWait: () => store.listAutomations().some(({ id }) => id === automation.id),
    closeChat: () => {
      for (const emit of completionListeners) {
        emit({ type: 'end' })
      }
    },
    answer: () => {
      journal.writeItem(
        { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'answer' },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'All clear.' }] },
        { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) } }
      )
      turn('completed')
    },
    cleanup: () => {
      first.stop()
      second.stop()
      journal.db.close()
      rmSync(journal.dir, { recursive: true, force: true })
    }
  }
}

describe('a launch counts as taken once its agent has the prompt', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-acceptance-test-'))
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'performance']
    })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it.each([
    'accepted',
    'twice',
    'event',
    'refused',
    'off',
    'clear',
    'limit',
    'stopped',
    'slow-other',
    'slow-refused'
  ])('restart proof %s', async (mode) => {
    const { f, saved, success, cleanup } = await restartBotRun(mode, (rig, once) =>
      quittingBotRuns('chat', false, rig, once)
    )
    try {
      await vi.waitFor(() => expect(saved().status).not.toBe('dispatched'))
      if (success) {
        expect(saved().status).toBe('completed')
        expect(f.posted).toEqual(['All clear.'])
        expect(f.alerts).toHaveLength(0)
        if (mode === 'event') {
          await vi.advanceTimersByTimeAsync(60_000)
          expect(f.hasWait()).toBe(false)
        }
      } else {
        expect(saved()).toMatchObject({ status: 'dispatch_failed' })
        expect(saved().errorCode).toBe('agentInterruptedOpenChat')
        expect(f.alerts).toHaveLength(1)
        expect(f.posted).toEqual([])
      }
    } finally {
      await cleanup()
    }
  })
  it('keeps a running bot turn and the event behind it open at quit, then records one interruption', async () => {
    const fixture = await quittingBotRuns()
    try {
      const saved = await fixture.startRun()
      const event = await fixture.startEvent()
      expect(event?.status).toBe('dispatched')

      fixture.first.stop()
      fixture.closeChat()
      await vi.advanceTimersByTimeAsync(0)
      expect(fixture.runs().map((run) => run.status)).toEqual(['dispatched', 'dispatched'])

      fixture.turn('interrupted')
      fixture.second.start()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().errorCode).toBe('agentInterruptedOpenChat')
      expect(fixture.runs().find((run) => run.id === event?.id)?.status).toBe('dispatched')
      expect(fixture.alerts).toHaveLength(1)
      expect(fixture.posted).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })

  it.each([true, false])(
    'restarts after a bot result post in flight at quit (delivered: %s)',
    async (delivered) => {
      const fixture = await quittingBotRuns('new')
      try {
        const saved = await fixture.startRun()
        fixture.answer()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(fixture.posted).toEqual(['All clear.'])
        fixture.first.stop()
        fixture.closeChat()
        fixture.firstPost.resolve(delivered)
        await vi.advanceTimersByTimeAsync(0)

        expect(saved().status).toBe(delivered ? 'completed' : 'dispatched')
        fixture.second.start()
        await vi.advanceTimersByTimeAsync(1_000)
        expect(saved().status).toBe('completed')
        expect(fixture.posted).toEqual(delivered ? ['All clear.'] : ['All clear.', 'All clear.'])
        expect(fixture.alerts).toEqual([])
        expect(fixture.notes).toEqual([])
      } finally {
        fixture.cleanup()
      }
    }
  )

  it('retries after sign-out is detected during quit without recording a delivery failure', async () => {
    const fixture = await quittingBotRuns('new')
    try {
      const saved = await fixture.startRun()
      const localPost = Promise.withResolvers<null>()
      fixture.delivery.localPost = localPost.promise
      fixture.answer()
      await vi.advanceTimersByTimeAsync(1_000)
      fixture.delivery.signedOut = true
      fixture.first.stop()
      localPost.resolve(null)
      await vi.advanceTimersByTimeAsync(0)

      expect(saved().status).toBe('dispatched')
      expect(fixture.runNotes).toEqual([])
      expect(fixture.notes).toEqual([])
      expect(fixture.alerts).toEqual([])
      fixture.delivery.signedOut = false
      fixture.firstPost.resolve(true)
      fixture.second.start()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().status).toBe('completed')
      expect(fixture.posted).toEqual(['All clear.'])
    } finally {
      fixture.cleanup()
    }
  })

  it('records one delivery failure when Orca quits after the sign-out note starts', async () => {
    const fixture = await quittingBotRuns('new')
    const note = Promise.withResolvers<void>()
    try {
      const saved = await fixture.startRun()
      fixture.delivery.signedOut = true
      fixture.delivery.runNote = note.promise
      fixture.answer()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(fixture.runNotes).toHaveLength(1)
      expect(saved().status).toBe('dispatched')

      fixture.first.stop()
      note.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(saved().status).toBe('dispatch_failed')
      expect(fixture.alerts).toHaveLength(1)

      fixture.delivery.signedOut = false
      fixture.firstPost.resolve(true)
      fixture.second.start()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().status).toBe('dispatch_failed')
      expect(fixture.posted).toEqual([])
      expect(fixture.runNotes).toHaveLength(1)
      expect(fixture.alerts).toHaveLength(1)
    } finally {
      note.resolve()
      fixture.cleanup()
    }
  })

  it.each(['proof', 'deadline', 'deadline after the clock moved back'] as const)(
    'keeps an unproven bot turn open until %s',
    async (end) => {
      const fixture = await quittingBotRuns()
      try {
        const saved = await fixture.startRun()
        fixture.first.stop()
        fixture.turn('unverifiable')
        fixture.second.start()
        const remaining = saved().dispatchedAt! + 6 * 60 * 60 * 1000 - Date.now()
        await vi.advanceTimersByTimeAsync(remaining - (end === 'proof' ? 60_000 : 1))
        expect(fixture.posted).toEqual([])
        expect(saved().status).toBe('dispatched')
        expect(fixture.alerts).toEqual([])

        if (end === 'proof') {
          fixture.turn('interrupted')
        } else if (end === 'deadline after the clock moved back') {
          vi.setSystemTime(Date.now() - 5_000)
        }
        await vi.advanceTimersByTimeAsync(1_000)
        expect(saved().errorCode).toBe('agentInterruptedOpenChat')
        expect(fixture.alerts).toHaveLength(1)
        expect(fixture.posted).toEqual([])
      } finally {
        fixture.cleanup()
      }
    }
  )

  it('posts the bot answer that arrives while an unproven read spans the deadline', async () => {
    const fixture = await quittingBotRuns('new')
    const release = Promise.withResolvers<void>()
    try {
      const saved = await fixture.startRun()
      fixture.firstPost.resolve(true)
      fixture.turn('unverifiable')
      const deadline = saved().dispatchedAt! + 6 * 60 * 60 * 1000
      await vi.advanceTimersByTimeAsync(deadline - Date.now() - 1)

      const captured = fixture.holdNextRead(release.promise)
      await vi.advanceTimersByTimeAsync(1)
      await captured
      fixture.answer()
      release.resolve()
      await vi.advanceTimersByTimeAsync(1_000)

      expect(saved().status).toBe('completed')
      expect(fixture.posted).toEqual(['All clear.'])
      expect(fixture.alerts).toEqual([])
    } finally {
      release.resolve()
      fixture.cleanup()
    }
  })

  it('uses the run’s follow-up answer when its first turn becomes proven', async () => {
    const fixture = await quittingBotRuns('new')
    try {
      const saved = await fixture.startRun()
      fixture.turn('unverifiable')
      await vi.advanceTimersByTimeAsync(1_000)
      fixture.addLaterTurns()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().status).toBe('dispatched')
      expect(fixture.posted).toEqual([])

      fixture.firstPost.resolve(true)
      fixture.answer()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().status).toBe('completed')
      expect(fixture.posted).toEqual(['Answer 9'])
      expect(fixture.alerts).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })

  it('returns unread immediately to a watcher without a deadline', async () => {
    const fixture = await quittingBotRuns()
    try {
      await fixture.startRun()
      fixture.first.stop()
      fixture.turn('unverifiable')
      const ended = fixture.watchWithoutDeadline()
      await vi.advanceTimersByTimeAsync(0)
      await expect(ended).resolves.toEqual({ unavailable: 'unread' })
    } finally {
      fixture.cleanup()
    }
  })

  it('gives an old running bot turn a minute once its end becomes unproven', async () => {
    const fixture = await quittingBotRuns()
    try {
      const saved = await fixture.startRun()
      await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000)
      fixture.turn('unverifiable')
      await vi.advanceTimersByTimeAsync(59_999)
      expect(saved().status).toBe('dispatched')
      expect(fixture.alerts).toEqual([])

      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().errorCode).toBe('agentInterruptedOpenChat')
      expect(fixture.alerts).toHaveLength(1)
    } finally {
      fixture.cleanup()
    }
  })

  it.each(['pending', 'running'] as const)(
    'handles a %s restart continuation at six hours from handover',
    async (state) => {
      const fixture = await quittingBotRuns()
      const watch = await fixture.watchRestart(state === 'running')
      const results: unknown[] = []
      const record = watch.done.then(
        (result) => results.push(result),
        (error: unknown) => results.push(error)
      )
      try {
        await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 60_000)
        expect(results).toEqual([])
        await vi.advanceTimersByTimeAsync(60_001)
        if (state === 'running') {
          await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
          expect(results).toEqual([])
          watch.finish()
          await vi.advanceTimersByTimeAsync(1_000)
          expect(results).toEqual([expect.objectContaining({ outcome: 'success' })])
        } else {
          expect(results).toEqual([
            { outcome: 'failure', message: '', interrupted: true, followedLimit: 'restart' }
          ])
        }
      } finally {
        watch.dispose()
        await record
        fixture.cleanup()
      }
    }
  )

  it('gives an unproven bot continuation a minute after a usage reset past six hours', async () => {
    const fixture = await quittingBotRuns('chat', true)
    try {
      const saved = await fixture.startRun()
      fixture.turn('completed', 'failure')
      await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000)
      expect(saved().status).toBe('dispatched')
      expect(fixture.alerts).toEqual([])

      await fixture.continueWithUnprovenTurn()
      await vi.advanceTimersByTimeAsync(59_999)
      expect(saved().status).toBe('dispatched')
      expect(fixture.alerts).toEqual([])

      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().errorCode).toBe('agentInterruptedOpenChat')
      expect(fixture.alerts).toHaveLength(1)
    } finally {
      fixture.cleanup()
    }
  })

  it('gives an unproven bot turn a fresh minute after running proof arrives at expiry', async () => {
    const fixture = await quittingBotRuns()
    try {
      const saved = await fixture.startRun()
      await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000 - 60_000)
      fixture.turn('unverifiable')
      await vi.advanceTimersByTimeAsync(60_299)
      fixture.turn('running')
      await vi.advanceTimersByTimeAsync(1_000)

      fixture.turn('unverifiable')
      await vi.advanceTimersByTimeAsync(59_999)
      expect(saved().status).toBe('dispatched')
      expect(fixture.alerts).toEqual([])

      await vi.advanceTimersByTimeAsync(1_000)
      expect(saved().errorCode).toBe('agentInterruptedOpenChat')
      expect(fixture.alerts).toHaveLength(1)
    } finally {
      fixture.cleanup()
    }
  })

  it.each(['chat', 'terminal'] as const)(
    'holds a manual %s run until the first window',
    async (surface) => {
      const { store, automation } = await storeWith({ launchSetupPatch: { surface } })
      let ready = false
      const service = new AutomationService(store, {
        allowRemoteHostScheduling: true,
        terminalLauncher: {
          available: () => ready,
          launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 't1' })
        },
        chatDispatcher: async () => ({
          workspaceId: 'r1::wt1',
          sessionKind: 'chat',
          chatSessionId: 'c1',
          terminalSessionId: null
        })
      })
      service.start({ waitForWindow: true })
      try {
        const run = await service.runNow(automation.id)
        const status = () =>
          store.listAutomationRuns(automation.id).find((r) => r.id === run.id)?.status
        await service.runInAutomationLane(automation.id, async () => {})
        expect(status()).toBe('pending')
        ready = true
        service.onWindowGraphReady()
        service.onWindowGraphReady()
        await vi.waitFor(() => expect(status()).toBe('dispatched'))
      } finally {
        service.stop()
      }
    }
  )

  it('keeps a move refusal translatable when the phone reads the failed run', async () => {
    const committed = reusedChatHost(Promise.resolve(), Promise.resolve())
    const { store, automation, service } = await reusedChatService(true)
    try {
      const run = await service.runNow(automation.id)
      const failed = await vi.waitFor(() => {
        const saved = store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
        assert(saved)
        expect(saved.status).toBe('dispatch_failed')
        return saved
      })
      expect(committed).toEqual([])
      expect(failed.errorCode).toBe('chatMoveInProgress')
      const { i18n, translate } = createOrcaI18n({
        englishResources: {},
        loadCatalog: async () => spanish
      })
      await i18n.changeLanguage('es')
      expect(automationRunErrorText(failed, translate)).toBe(
        spanish.automations.runFailures.chatMoveInProgress
      )
    } finally {
      service.stop()
    }
  })

  it('retains skipped setup review when terminal prompt delivery fails', async () => {
    const { store, automation } = await storeWith({
      workspaceMode: 'new_per_run',
      setupDecision: 'run',
      setupTrustHash: 'a'.repeat(64)
    })
    const service = new AutomationService(store, {
      terminalLauncher: {
        available: () => true,
        launch: async () => ({
          workspaceId: 'r1::wt-new',
          terminalSessionId: 't1',
          setupSkippedReason: 'setup-changed',
          setupSkippedContent: { contentHash: 'b'.repeat(64), scriptContent: 'npm ci' },
          delivery: Promise.resolve({ error: 'Prompt not delivered' })
        })
      }
    })
    try {
      const run = await service.runNow(automation.id)
      const failed = await vi.waitFor(() => {
        const saved = store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
        assert(saved)
        expect(saved.status).toBe('dispatch_failed')
        return saved
      })
      expect(failed.error).toBe('Prompt not delivered')
      expect(failed.setupSkippedReason).toBe('setup-changed')
      expect(failed.setupSkippedContent).toEqual({
        contentHash: 'b'.repeat(64),
        scriptContent: 'npm ci'
      })
    } finally {
      service.stop()
    }
  })

  it("never admits a reused chat's prompt once its limit ran out while the journal was busy", async () => {
    const journal = hold(undefined)
    const committed = reusedChatHost(journal.held, Promise.resolve())
    const { store, automation, service } = await reusedChatService()

    const failed = await failThenWake(
      service,
      store,
      automation.id,
      STRUCTURED_AGENT_SESSION_START_WAIT_MS,
      journal.release
    )

    expect(failed).toMatchObject({ status: 'dispatch_failed', errorCode: 'chatDidNotTakeRun' })
    expect(committed).toEqual([])
    service.stop()
  })
})
