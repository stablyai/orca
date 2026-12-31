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
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import type { Automation } from '#shared/automations/automation-definition'
import { parseAgentSessionOperationTimestamp } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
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
})
