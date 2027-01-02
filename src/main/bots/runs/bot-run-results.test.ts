import { wireRefusalFailureCode } from '../turns/bot-turn-failure-fields'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { AutomationResultNote } from '#shared/bots/automations/bot-automation-result-note'
import { makeTestBot } from '../core/bot.test-fixture'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions
} from '../../automations/bot-automation-launch'
import { watchAndDeliverBotRun } from '../../automations/bot-run-watch-delivery'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import type { Automation } from '#shared/automations/automation-definition'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { resolveReattachedBotRunDeliveryTarget } from '../../automations/observation/runtime-bot-run-observer'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'
import { postToLocalResultPlace } from './bot-result-place'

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

  it('saves the reason that is true for each failure, never a guess', async () => {
    const codeOf = async (
      result: Parameters<typeof makeResult>[0],
      deps?: Parameters<typeof harness>[0]
    ) => (await deliverBotRunResult(harness(deps).deps, makeResult(result))).errorCode
    const failed = { outcome: 'failure', message: '' } as const
    const inChat = { runsIn: 'new', resultsTo: 'chat', letBotReact: false } as const

    for (const [ended, errorCode] of [
      [{ unavailable: 'removed' }, 'botMessageRemoved'],
      [{ unavailable: 'unread' }, 'botResultUnread'],
      [{ unavailable: 'shared' }, undefined],
      [{ ...failed, refused: true }, 'sendRefused'],
      [{ ...failed, refused: true, refusal: { kind: 'startFailed' } }, 'sendStartFailed'],
      [{ ...failed, refused: true, refusal: { kind: 'notSignedIn' } }, 'agentAuthFailed'],
      [{ ...failed, refused: true, refusal: { kind: 'newerKind' } }, 'sendRefused'],
      [{ ...failed, interrupted: true }, 'agentInterruptedOpenChat'],
      [{ ...failed, failureCause: 'usageLimitReached' }, 'agentUsageLimit'],
      [{ ...failed, failureCause: 'rawProviderError' }, 'providerError'],
      [{ ...failed, failureCause: 'providerRejected' }, 'providerRejected'],
      [{ ...failed, failureCause: 'providerSafetyStopped' }, 'providerSafetyStopped'],
      [{ ...failed, failureCause: 'compactionUnconfirmed' }, 'botTurnFailed'],
      [failed, 'botTurnFailed'],
      [{ outcome: 'cancellation', message: '' }, 'botTurnCancelled'],
      [{ outcome: 'superseded', message: '' }, 'botTurnSuperseded'],
      [{ outcome: 'success', message: '   ' }, 'botEmptyReply'],
      [{ outcome: 'success', message: 'Hi', backgroundTimedOut: true }, 'botBackgroundTimedOut']
    ] as const) {
      expect(await codeOf({ ended })).toBe(errorCode)
    }

    const rejected = async () => ({
      ok: false as const,
      status: 500,
      error: 'reject',
      retryAfterMs: null
    })
    const throws = async () => {
      throw new Error('fail')
    }
    expect(await codeOf({}, { cloudSignedOut: () => true })).toBe('botCloudSignedOut')
    expect(await codeOf({}, { postAsBot: () => null })).toBe('botCloudDisconnected')
    expect(await codeOf({}, { postAsBot: rejected })).toBe('botCloudPostFailed')
    expect(await codeOf({ target: inChat }, { noteToChat: throws })).toBe('botNoteDeliveryFailed')
    expect(await codeOf({ target: { ...inChat, letBotReact: true } }, { sendToChat: throws })).toBe(
      'botChatDeliveryFailed'
    )

    // Real postToLocalResultPlace: cloud refusals carry Orca Cloud codes; unlinked local apps stay local.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: none of these refusal paths enqueue via runtime.
    const unusedRuntime = {} as Parameters<typeof postToLocalResultPlace>[0]
    const discordRef = 'discord:7:9'
    const teamsRef = 'teams:11111111-2222-3333-4444-555555555555:chan-1'
    const larkRef = 'lark:cli_1:oc_group'
    const telegramRef = 'telegram:12345:-1001'
    const placeFailureCases = [
      {
        ref: discordRef,
        features: null,
        status: 'dispatch_failed',
        errorCode: 'botCloudDisconnected',
        error: "Orca Cloud isn't connected, so the result wasn't posted."
      },
      {
        ref: teamsRef,
        features: null,
        status: 'dispatch_failed',
        errorCode: 'botCloudDisconnected',
        error: "Orca Cloud isn't connected, so the result wasn't posted."
      },
      {
        ref: discordRef,
        features: new Set<string>(),
        status: 'dispatch_failed',
        errorCode: 'botCloudPostFailed',
        error:
          "Results can't go to a channel in Discord yet: this computer's Orca Cloud doesn't support it."
      },
      {
        ref: teamsRef,
        features: new Set<string>(),
        status: 'dispatch_failed',
        errorCode: 'botCloudPostFailed',
        error:
          "Results can't go to a channel in Microsoft Teams yet: this computer's Orca Cloud doesn't support it."
      },
      {
        ref: larkRef,
        features: null,
        status: 'dispatch_failed',
        errorCode: 'botLocalPostFailed',
        error: "Ada isn't connected to Feishu / Lark, so its results can't go there."
      },
      {
        ref: telegramRef,
        features: null,
        status: 'dispatch_failed',
        errorCode: 'botLocalPostFailed',
        error: "Ada isn't connected to Telegram, so its results can't go there."
      }
    ] as const
    const placeResults = await Promise.all(
      placeFailureCases.map(async ({ ref, features }) => {
        const completion = await deliverBotRunResult(
          harness({
            postToLocalPlace: (bot, place, post) =>
              postToLocalResultPlace(unusedRuntime, bot, place, post, async () => features)
          }).deps,
          makeResult({ target: { resultsTo: { channel: ref, ref } } })
        )
        return {
          ref,
          status: completion.status,
          errorCode: completion.errorCode,
          error: completion.error
        }
      })
    )
    expect(placeResults).toEqual(
      placeFailureCases.map(({ ref, status, errorCode, error }) => ({
        ref,
        status,
        errorCode,
        error
      }))
    )

    // A lost answer is not a refusal, and a busy host is retryable.
    expect(
      wireRefusalFailureCode({
        code: 'agent_session_operation_unknown',
        details: { reason: 'resultLost' }
      })
    ).toBe('chatPromptUnconfirmed')
    expect(wireRefusalFailureCode({ code: 'agent_session_operation_capacity' })).toBe(
      'transientStartFailure'
    )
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
