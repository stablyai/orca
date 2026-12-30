import { rmSync } from 'node:fs'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { describe, expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { AutomationResultNote } from '#shared/bots/automations/bot-automation-result-note'
import { makeTestBot } from '../core/bot.test-fixture'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions
} from '../../automations/bot-automation-launch'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import type { Automation } from '#shared/automations/automation-definition'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'
import { BOT_RUN_RESULT_COPY as COPY } from './bot-run-result-note'
import { claudeTurnLifecycleIdentity } from '../../claude/structured/turns/claude-turn-lifecycle-item'
import { CLAUDE_SESSION, NOW, openRunJournal } from './bot-run-background-work.test-fixture'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const BOT = makeTestBot({ name: 'Ada', chatSessionId: 'owner-home' })

function harness(overrides?: Partial<BotRunDeliveryDependencies>) {
  const notices: OwnerNotice[] = []
  const notes: AutomationResultNote[] = []
  const runNotes: string[] = []
  const deps: BotRunDeliveryDependencies = {
    sendToChat: async () => {},
    noteToChat: async (_bot, _home, note) => {
      notes.push(note)
    },
    homeOf: () => 'owner',
    postAsBot: async () => ({ ok: true, value: {} }),
    cloudSignedOut: () => false,
    noteToRun: async (_sessionId, _noteId, text) => {
      runNotes.push(text)
    },
    replyInThread: async () => ({ ok: true, value: {} }),
    postToOwner: async () => ({
      ok: true,
      target: {
        source: 'lark',
        externalId: 'cli_1:open_id:ou_owner',
        label: 'your Feishu / Lark DM',
        lastUsedAt: 0
      }
    }),
    turnForOf: async () => 'owner',
    notify: (notice) => {
      notices.push(notice)
    },
    ...overrides
  }
  return { deps, notices, notes, runNotes }
}

function makeResult(overrides?: {
  automation?: Partial<BotRunResult['automation']>
  run?: Partial<BotRunResult['run']>
  target?: Partial<BotRunResult['target']>
  ended?: BotRunResult['ended']
}): BotRunResult {
  return {
    automation: {
      id: 'auto-1',
      name: 'Morning check',
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C123' } },
      ...overrides?.automation
    },
    run: { id: 'run-1', trigger: 'scheduled', createdAt: 1_700_000_000_000, ...overrides?.run },
    bot: BOT,
    target: {
      runsIn: 'new',
      resultsTo: { channel: 'C123' },
      letBotReact: false,
      ...overrides?.target
    },
    sessionId: 'orca_session_id:run-session-1',
    ended: overrides?.ended ?? { outcome: 'success', message: 'All green.' }
  }
}

async function sharedTurn(text: string, turnId: 'initial' | 'follow-up' = 'initial') {
  let clock = NOW
  const journal = openRunJournal('orca_session_id:run-session-1', 'claude', () => clock++)
  try {
    const send = journal.admitPrompt('run', 'Check status.', 'u-run')
    const initial = claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'initial')
    const opener = {
      kind: 'turn' as const,
      turnId: 'initial',
      userItemId: agentJournalSubmissionKey('run')
    }
    if (turnId === 'follow-up') {
      journal.writeItem(initial, { ...opener, state: 'completed', outcome: 'success' })
    }
    const turn = claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnId)
    const turnScope = { kind: 'turn' as const, turnItemId: agentJournalItemKey(turn) }
    const row =
      turnId === 'initial'
        ? opener
        : { kind: 'turn' as const, turnId, originTurnItemId: agentJournalItemKey(initial) }
    journal.writeItem(turn, { ...row, state: 'running' })
    journal.admitPrompt('other', 'Any news?', 'u-other', { turn, via: 'steer' }, turnScope)
    journal.writeItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'answer' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope }
    )
    journal.writeItem(turn, { ...row, state: 'completed', outcome: 'success' })
    const watch = watchBotTurnEnds(
      {
        subscribeTurnCompletions: () => () => {},
        subscribe: async () => () => {},
        currentWork: async () => null,
        journalReads: async () => journal.reads
      },
      { waitForBackgroundWork: true }
    )
    return await watch.next(send)
  } finally {
    journal.db.close()
    rmSync(journal.dir, { recursive: true, force: true })
  }
}

describe('a run answered together with another message', () => {
  it('leaves a Chat note saying why nothing was posted, with no owner alert', async () => {
    const h = harness()
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false },
        ended: await sharedTurn('A reply to both messages.')
      })
    )
    expect(completion).toMatchObject({ status: 'completed', outputSnapshot: null })
    expect(h.notices).toHaveLength(0)
    expect(h.notes).toEqual([
      {
        automationId: 'auto-1',
        automationName: 'Morning check',
        botName: 'Ada',
        runId: 'run-1',
        sessionId: 'orca_session_id:run-session-1',
        outcome: 'finished',
        result: COPY.unavailable.shared,
        at: expect.any(Number),
        trigger: 'schedule'
      }
    ])
  })

  it.each([
    { resultsTo: 'none' },
    { resultsTo: 'owner' },
    { resultsTo: { channel: 'C123' } },
    { resultsTo: 'chat', letBotReact: true }
  ] as const)('leaves no Home note for %j', async (target) => {
    const h = harness()
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({ target, ended: { unavailable: 'shared' } })
    )
    expect(completion).toMatchObject({ status: 'completed', outputSnapshot: null })
    expect(h.notes).toHaveLength(0)
    expect(h.notices).toHaveLength(0)
  })

  it.each(['initial', 'follow-up'] as const)(
    'stays silent when another message joins the %s turn answered with NO_REPLY',
    async (turnId) => {
      const h = harness()
      const ended = await sharedTurn('NO_REPLY', turnId)
      expect(ended).toMatchObject({ unavailable: 'shared' })
      const completion = await deliverBotRunResult(
        h.deps,
        makeResult({ target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false }, ended })
      )
      expect(completion).toMatchObject({ status: 'completed', outputSnapshot: null })
      expect(h.notes).toHaveLength(0)
      expect(h.notices).toHaveLength(0)
    }
  )

  it('carries the other answer when a shared turn failed', async () => {
    const h = harness()
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({ ended: { outcome: 'failure', message: '' } })
    )
    expect(completion.status).toBe('dispatch_failed')
  })
})

describe('deliverBotRunResult status table', () => {
  const triggers = [{ id: 'hook-1', source: 'webhook', event: 'call', rev: 0 }]
  const call = {
    triggerId: 'hook-1',
    source: 'webhook',
    event: 'call',
    key: 'call-1',
    occurredAt: 1
  }
  it.each([
    { name: 'a scheduled run', trigger: 'scheduled', reconciles: true },
    {
      name: 'a scheduled run beside triggers',
      trigger: 'scheduled',
      on: triggers,
      reconciles: true
    },
    { name: 'an event run', trigger: 'event', on: triggers, event: call, reconciles: false },
    { name: 'a Run now replay', trigger: 'manual', on: triggers, event: call, reconciles: false }
  ])('reconciles $name whose delivery failed: $reconciles', async (releaseCase) => {
    const { trigger, on, event, reconciles } = releaseCase
    const released: ({ succeeded: boolean } | undefined)[] = []
    const send = { sessionId: 's-1', clientMessageId: 'm-1', fingerprint: 'f' }
    const sessions: BotAutomationSessions = {
      startConversation: async () => send,
      sendToBotChat: async () => send,
      sendToSession: async () => send,
      release: async (_sessionId, reconcile) => {
        released.push(reconcile ? { succeeded: reconcile.succeeded } : undefined)
      },
      sendToChat: async () => send,
      homeOf: () => 'owner'
    }
    const h = harness({ cloudSignedOut: () => true })
    const dispatch = createBotAutomationDispatcher(
      sessions,
      {
        watch: async () => ({
          next: async () => ({ outcome: 'success', message: 'Report ready.' }),
          dispose: () => {}
        }),
        deliver: (result) => deliverBotRunResult(h.deps, result),
        couldNotStart: () => {}
      },
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomationDispatcher reads only these automation fields.
    const automation = {
      id: 'auto-1',
      name: 'Morning check',
      prompt: 'Check status.',
      enabled: true,
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C123' } },
      on
    } as Automation
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomationDispatcher reads only these run fields.
    const run = {
      id: 'run-1',
      trigger,
      title: 'Morning check',
      scheduledFor: 100,
      event
    } as AutomationRun
    const launched = await dispatch({
      automation,
      run,
      target: { ok: true, cwd: '/', bot: BOT, workspaceId: 'w1', runsIn: 'new' },
      gate: createAutomationLaunchGate(() => true)
    })
    const completion = await launched.completion
    expect(completion?.status).toBe('dispatch_failed')
    expect(released).toEqual([reconciles ? { succeeded: false } : undefined])
  })

  it('sends Chat results with a valid run-derived operation id for idempotent retries', async () => {
    const messageIds: string[] = []
    const h = harness({
      sendToChat: async (_bot, _home, _text, _from, messageId) => {
        messageIds.push(messageId)
      }
    })
    const run = { id: 'run-chat-42', createdAt: 1_700_000_000_000 }
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({
        run,
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: true }
      })
    )
    expect(completion.status).toBe('completed')
    const expectedId = automationRunOperationId(run, 'run-result')
    expect(messageIds).toEqual([expectedId])
    expect(parseAgentSessionOperationTimestamp(expectedId)).toBe(run.createdAt)
  })
})
