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

  it('assigns closed-list reason codes to unavailable, refused, failed-turn, and undelivered bot outcomes without changing text or flags', async () => {
    const h = harness()
    for (const [unavailable, errorCode] of [
      ['removed', 'botMessageRemoved'],
      ['stopped', 'botMessageStopped'],
      ['edited', 'botMessageEdited'],
      ['unattributed', 'botResultUnattributed'],
      ['unread', 'botResultUnread']
    ] as const) {
      expect(
        await deliverBotRunResult(h.deps, makeResult({ ended: { unavailable } }))
      ).toMatchObject({ status: 'dispatch_failed', errorCode })
    }
    const shared = await deliverBotRunResult(
      h.deps,
      makeResult({ ended: { unavailable: 'shared' } })
    )
    expect(shared.status).toBe('completed')
    expect(shared.errorCode).toBeUndefined()

    // Refused sends: retryable transient start, auth refusal, plain refusal.
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({
          ended: {
            outcome: 'failure',
            message: '',
            refused: true,
            refusal: { kind: 'startFailed' }
          }
        })
      )
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'sendStartFailed',
      notStarted: true,
      retryableStartFailure: true
    })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({
          ended: {
            outcome: 'failure',
            message: '',
            refused: true,
            refusal: { kind: 'notSignedIn' }
          }
        })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'agentAuthFailed', notStarted: true })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ ended: { outcome: 'failure', message: '', refused: true } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'sendRefused', notStarted: true })

    // Turn outcomes: interrupted keeps existing code; typed kind, raw provider error, bare failure, cancellation, superseded.
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ ended: { outcome: 'failure', message: '', interrupted: true } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'agentInterruptedOpenChat' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({
          ended: {
            outcome: 'failure',
            message: '',
            error: 'Hit usage limit.',
            failureCause: 'usageLimitReached'
          }
        })
      )
    ).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'agentUsageLimit',
      error: 'Hit usage limit.'
    })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({
          ended: {
            outcome: 'failure',
            message: '',
            error: 'Gateway 502',
            failureCause: 'rawProviderError'
          }
        })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'providerError', error: 'Gateway 502' })
    expect(
      await deliverBotRunResult(h.deps, makeResult({ ended: { outcome: 'failure', message: '' } }))
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botTurnFailed' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ ended: { outcome: 'cancellation', message: '' } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botTurnCancelled' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ ended: { outcome: 'superseded', message: '' } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botTurnSuperseded' })

    // A code never blames a provider outage for a refused prompt, a safety stop or a missing answer.
    for (const [failureCause, errorCode] of [
      ['providerRejected', 'providerRejected'],
      ['providerSafetyStopped', 'providerSafetyStopped'],
      ['antigravityAuthUnreachable', 'providerUnavailable'],
      ['permissionCheckUnavailable', 'botTurnFailed'],
      ['compactionUnconfirmed', 'botTurnFailed']
    ] as const) {
      expect(
        await deliverBotRunResult(
          h.deps,
          makeResult({ ended: { outcome: 'failure', message: '', failureCause } })
        )
      ).toMatchObject({ errorCode })
    }

    // Delivery failures + quiet/no-post successes.
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ ended: { outcome: 'success', message: 'NO_REPLY' } })
      )
    ).toMatchObject({ status: 'completed' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({
          ended: { outcome: 'success', message: 'Still working', backgroundTimedOut: true }
        })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botBackgroundTimedOut' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({
          automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
          run: { trigger: 'event' },
          target: { runsIn: 'new', resultsTo: 'none', letBotReact: false }
        })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botMissingThread' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ ended: { outcome: 'success', message: '   ' } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botEmptyReply' })
    expect(
      await deliverBotRunResult(
        harness({
          replyInThread: async () => ({
            ok: false,
            status: 500,
            error: 'boom',
            retryAfterMs: null
          })
        }).deps,
        makeResult({
          target: {
            runsIn: 'new',
            resultsTo: 'thread',
            letBotReact: false,
            threadPost: { source: 'slack', channelId: 'C1', threadTs: '1' } as never
          }
        })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botThreadPostFailed' })
    expect(
      await deliverBotRunResult(
        harness({
          noteToChat: async () => {
            throw new Error('note fail')
          }
        }).deps,
        makeResult({ target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botNoteDeliveryFailed' })
    expect(
      await deliverBotRunResult(
        harness({
          sendToChat: async () => {
            throw new Error('chat fail')
          }
        }).deps,
        makeResult({ target: { runsIn: 'new', resultsTo: 'chat', letBotReact: true } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botChatDeliveryFailed' })
    expect(
      await deliverBotRunResult(
        harness({
          postToOwner: async () => ({
            ok: false,
            reason: 'no_owner_connector',
            message: 'No DM'
          })
        }).deps,
        makeResult({ target: { runsIn: 'new', resultsTo: 'owner', letBotReact: false } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botOwnerPostFailed' })
    expect(
      await deliverBotRunResult(
        h.deps,
        makeResult({ target: { runsIn: 'new', resultsTo: 'bad' as never, letBotReact: false } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botInvalidDestination' })
    expect(
      await deliverBotRunResult(
        harness({ postToLocalPlace: async () => ({ error: 'local fail' }) }).deps,
        makeResult({ target: { runsIn: 'new', resultsTo: { channel: 'C1' }, letBotReact: false } })
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botLocalPostFailed' })
    expect(
      await deliverBotRunResult(harness({ cloudSignedOut: () => true }).deps, makeResult())
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botCloudSignedOut' })
    expect(
      await deliverBotRunResult(harness({ postAsBot: () => null }).deps, makeResult())
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botCloudDisconnected' })
    expect(
      await deliverBotRunResult(
        harness({
          postAsBot: async () => ({ ok: false, status: 500, error: 'reject', retryAfterMs: null })
        }).deps,
        makeResult()
      )
    ).toMatchObject({ status: 'dispatch_failed', errorCode: 'botCloudPostFailed' })
  })
})
