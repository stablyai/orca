import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { AutomationResultNote } from '#shared/bots/automations/bot-automation-result-note'
import { makeTestBot } from '../core/bot.test-fixture'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions
} from '../../automations/bot-automation-launch'
import {
  watchAndDeliverBotRun,
  type WatchBotRunDelivery
} from '../../automations/bot-run-watch-delivery'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import type { Automation } from '#shared/automations/automation-definition'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { resolveReattachedBotRunDeliveryTarget } from '../../automations/observation/runtime-bot-run-observer'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import { resolveRunBackgroundWork } from './bot-run-background-work'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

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

describe('deliverBotRunResult status table', () => {
  const target = {
    botId: BOT.id,
    runsIn: 'new',
    resultsTo: 'chat',
    skipNoteOnNoReply: true
  } as const

  it('keeps a marked summary in history without silencing a separate answer or example', async () => {
    const h = harness()
    const deliver = async (...texts: string[]) => {
      const items = texts.map<AgentJournalRenderItem>((text, sequence) => ({
        itemId: `reply-${sequence}`,
        revision: 1,
        sequence,
        observedAt: 0,
        turnScope: { kind: 'turn', turnItemId: 't' },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
      }))
      const ended = resolveRunBackgroundWork(
        { items, submissions: [], cursor: { epoch: 'e', sequence: items.length } },
        { itemId: 't', turn: { turnId: 't', state: 'completed', outcome: 'success' } },
        [],
        false
      )
      if ('waitingSince' in ended) {
        throw new Error('Expected a settled turn')
      }
      return deliverBotRunResult(h.deps, makeResult({ automation: { bot: target }, target, ended }))
    }

    expect(await deliver('All checks passed.\r\n\r\nNO_REPLY\r\n')).toMatchObject({
      status: 'completed',
      outputSnapshot: { content: 'All checks passed.' }
    })
    await deliver('The service is down.', 'NO_REPLY')
    await deliver('Example:\n```text\nNO_REPLY')
    expect(h.notes.map((note) => note.result)).toEqual([
      'The service is down.',
      'Example:\n```text\nNO_REPLY'
    ])
  })

  it('keeps a run resumable on shutdown but fails a launch withdrawn during marker parsing', async () => {
    const h = harness()
    const message = 'Example:\n~~~text\nNO_REPLY'
    const { automation, run, sessionId } = makeResult({ automation: { bot: target } })
    const watch = (guard: Pick<WatchBotRunDelivery, 'signal' | 'isOpen'>, stop?: () => void) =>
      watchAndDeliverBotRun({
        ...guard,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch and note use only the result's automation fields.
        automation: automation as Automation,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: release additionally reads scheduledFor and optional event and rerun.
        run: { ...run, scheduledFor: run.createdAt } as AutomationRun,
        bot: BOT,
        runsIn: 'new',
        resultsTo: 'chat',
        ownsConversation: true,
        send: { sessionId, clientMessageId: 'm-1', fingerprint: 'f' },
        turns: {
          next: async () => ({ outcome: 'success', message, markedBotReply: message }),
          dispose: () => {}
        },
        sessions: { release: async () => {} },
        results: {
          deliver(result) {
            const pending = deliverBotRunResult(h.deps, result)
            stop?.()
            return pending
          }
        }
      })

    const shutdown = new AbortController()
    const reason = new Error('Host shutting down')
    await expect(watch({ signal: shutdown.signal }, () => shutdown.abort(reason))).rejects.toBe(
      reason
    )

    expect(h.notes).toEqual([])
    expect(await watch({})).toMatchObject({
      status: 'completed',
      outputSnapshot: { content: message }
    })

    const gate = createAutomationLaunchGate(() => true)
    expect(await watch({ isOpen: gate.open }, gate.withdraw)).toMatchObject({
      status: 'dispatch_failed'
    })
    expect(h.notes.map((note) => note.result)).toEqual([message])
  })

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

  it.each([
    {
      name: 'a deployment, which has no thread',
      kind: 'deploy_finished',
      subject: undefined,
      status: 'completed'
    },
    {
      name: 'a deployment whose rule was changed to none before it started',
      kind: 'deploy_finished',
      subject: undefined,
      now: 'none',
      status: 'completed'
    },
    {
      name: 'a pull request the cloud bound no thread for',
      kind: 'pr_merged',
      subject: 'acme/web#8',
      status: 'dispatch_failed'
    }
  ])(
    'answers in the thread or in the Chat, also after a restart: $name',
    async ({ kind, subject, now = 'thread', status }) => {
      const send = { sessionId: 's-1', clientMessageId: 'm-1', fingerprint: 'f' }
      const h = harness()
      const dispatch = createBotAutomationDispatcher(
        {
          startConversation: async () => send,
          sendToBotChat: async () => send,
          sendToSession: async () => send,
          release: async () => {},
          sendToChat: async () => send,
          homeOf: () => 'owner'
        },
        {
          watch: async () => ({
            next: async () => ({ outcome: 'success', message: 'Deployed fine.' }),
            dispose: () => {}
          }),
          deliver: (result) => deliverBotRunResult(h.deps, result),
          couldNotStart: () => {}
        },
        undefined,
        () => BOT_WORK_CHOICE_DEFAULTS
      )
      const event = {
        triggerId: 't',
        source: 'github',
        event: kind,
        key: 'k',
        occurredAt: 1,
        subject
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher and the observer read only these automation fields.
      const automation = {
        id: 'auto-1',
        name: 'Deploys',
        prompt: 'Check it.',
        dtstart: 1,
        bot: { botId: BOT.id, runsIn: 'new', resultsTo: now }
      } as Automation
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher and the observer read only these run fields.
      const run = {
        id: 'run-1',
        trigger: 'event',
        title: 'Deploys',
        event,
        resultsTo: 'thread'
      } as AutomationRun
      const launched = await dispatch({
        automation,
        run,
        target: { ok: true, cwd: '/', bot: BOT, workspaceId: 'w1', runsIn: 'new' },
        gate: createAutomationLaunchGate(() => true)
      })
      expect((await launched.completion)?.status).toBe(status)
      const answers = () => h.notes.filter((note) => note.result === 'Deployed fine.').length
      expect(answers()).toBe(status === 'completed' ? 1 : 0)

      h.notes.length = 0
      const pickedUp = await deliverBotRunResult(h.deps, {
        ...makeResult({
          automation,
          run,
          ended: { outcome: 'success', message: 'Deployed fine.' }
        }),
        target: resolveReattachedBotRunDeliveryTarget(automation, run, BOT, 's-1')
      })
      expect(pickedUp.status).toBe(status)
      expect(answers()).toBe(status === 'completed' ? 1 : 0)
    }
  )

  it('wakes no bot for a run made for its thread when the rule was edited before a restart', async () => {
    const turnsStarted: string[] = []
    const h = harness({
      sendToChat: async (_bot, _home, text) => {
        turnsStarted.push(text)
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer and the delivery read only these automation fields.
    const automation = {
      id: 'auto-1',
      name: 'Deploys',
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'none', letBotReact: true }
    } as Automation
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer and the delivery read only these run fields.
    const run = {
      id: 'run-1',
      trigger: 'event',
      event: {
        triggerId: 't',
        source: 'github',
        event: 'deploy_finished',
        key: 'k',
        occurredAt: 1
      },
      resultsTo: 'thread'
    } as AutomationRun
    const completion = await watchAndDeliverBotRun({
      turns: {
        next: async () => ({ outcome: 'success', message: 'Deployed fine.' }),
        dispose: () => {}
      },
      send: { sessionId: 's-1', clientMessageId: 'm-1', fingerprint: 'f' },
      results: { deliver: (result) => deliverBotRunResult(h.deps, result) },
      sessions: { release: async () => {} },
      automation,
      run,
      bot: BOT,
      ...resolveReattachedBotRunDeliveryTarget(automation, run, BOT, 's-1')
    })
    expect(completion.status).toBe('completed')
    expect(turnsStarted).toEqual([])
    expect(h.notes.map((note) => note.result)).toEqual(['Deployed fine.'])
  })

  it.each([
    { made: 'thread', edited: 'none', status: 'dispatch_failed' },
    { made: 'none', edited: 'thread', status: 'completed' }
  ] as const)(
    'ends a run made for $made as $status when the rule was changed to $edited meanwhile',
    async ({ made, edited, status }) => {
      const automation = { bot: { botId: BOT.id, runsIn: 'new' as const, resultsTo: edited } }
      const run: Partial<AutomationRun> = {
        trigger: 'event',
        // A pull request the cloud bound no thread for.
        event: {
          triggerId: 't',
          source: 'github',
          event: 'pr_merged',
          key: 'k',
          occurredAt: 1,
          subject: 'acme/web#8'
        },
        resultsTo: made
      }
      const completion = await deliverBotRunResult(
        harness().deps,
        makeResult({
          automation,
          run,
          target: resolveReattachedBotRunDeliveryTarget(
            automation,
            { trigger: 'event', event: run.event, resultsTo: made },
            BOT,
            's-1'
          )
        })
      )
      expect(completion.status).toBe(status)
    }
  )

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

  it.each([{ letBotReact: false }, { letBotReact: true }])(
    'leaves an answer that is only a page in the Chat, named for older apps (bot reacts: $letBotReact)',
    async ({ letBotReact }) => {
      const h = harness()
      const page = '::orca-visual{file="report.html" title="Build report"}'
      const completion = await deliverBotRunResult(
        h.deps,
        makeResult({
          target: { resultsTo: 'chat', letBotReact },
          // The second page is past the note's limit, which cuts through its line.
          ended: {
            outcome: 'success',
            message: '',
            messageWithPages: `${page}\n${' '.repeat(7_930)}\n${page}`
          }
        })
      )
      expect(completion.status).toBe('completed')
      expect(h.notices).toEqual([])
      expect(h.notes).toMatchObject([{ outcome: 'finished', result: 'Build report' }])
      expect(h.notes[0]?.resultWithPages?.split('\n')).toEqual([page, ' '.repeat(7_930), '…'])
    }
  )
})
