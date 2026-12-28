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
import { redeliverBotRunResult } from './bot-run-result-redeliver'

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

  it('records the delivery stage on the completion', async () => {
    const h = harness()
    const completion = await deliverBotRunResult(h.deps, makeResult())
    expect(completion.status).toBe('completed')
    expect(completion.delivery).toMatchObject({
      target: 'channel',
      state: 'sent',
      postId: 'run-1'
    })
  })

  it('keeps the snapshot and marks delivery unknown when the post throws', async () => {
    const h = harness({
      postAsBot: async () => {
        throw new Error('socket hangup')
      }
    })
    const completion = await deliverBotRunResult(h.deps, makeResult())
    expect(completion.status).toBe('dispatch_failed')
    expect(completion.outputSnapshot?.content).toBe('All green.')
    expect(completion.delivery).toMatchObject({
      target: 'channel',
      state: 'unknown',
      postId: 'run-1',
      error: 'socket hangup'
    })
    expect(typeof completion.delivery?.at).toBe('number')
  })

  it('marks delivery failed only for a deterministic refusal', async () => {
    const h = harness({
      postAsBot: async () => ({ ok: false, status: 500, error: 'boom', retryAfterMs: null })
    })
    const completion = await deliverBotRunResult(h.deps, makeResult())
    expect(completion.delivery?.state).toBe('failed')
  })

  it('needs no delivery for a quiet result', async () => {
    const h = harness()
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({ ended: { outcome: 'success', message: 'NO_REPLY' } })
    )
    expect(completion.status).toBe('completed')
    expect(completion.delivery).toMatchObject({ state: 'not_required', detail: 'quiet' })
  })

  const CHECK_RESULT = {
    command: 'test -f report-2026-12-27.md',
    exitCode: 1,
    timedOut: false,
    durationMs: 4,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    error: null,
    startedAt: 1,
    completedAt: 2
  }

  it('blocks delivery at the verify stage when the artifact check fails', async () => {
    let posted = 0
    const h = harness({
      postAsBot: async () => {
        posted += 1
        return { ok: true, value: {} }
      },
      runArtifactCheck: async () => CHECK_RESULT
    })
    const completion = await deliverBotRunResult(h.deps, makeResult())
    expect(completion.status).toBe('dispatch_failed')
    expect(completion.error).toMatch(/Artifact check exited with code 1/)
    expect(completion.outputSnapshot?.content).toBe('All green.')
    expect(completion.artifactCheckResult).toEqual(CHECK_RESULT)
    expect(completion.delivery).toMatchObject({
      state: 'skipped',
      detail: 'artifact_check_failed'
    })
    expect(posted).toBe(0)
  })

  it('delivers and records the check when the artifact check passes', async () => {
    const h = harness({
      runArtifactCheck: async () => ({ ...CHECK_RESULT, exitCode: 0 })
    })
    const completion = await deliverBotRunResult(h.deps, makeResult())
    expect(completion.status).toBe('completed')
    expect(completion.artifactCheckResult?.exitCode).toBe(0)
    expect(completion.delivery?.state).toBe('sent')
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

describe('redeliverBotRunResult', () => {
  it('reposts the recorded result under the same idempotency key without rerunning or re-alerting', async () => {
    const postIds: string[] = []
    const h = harness({
      postAsBot: async (_bot, body) => {
        postIds.push(body.postId)
        return { ok: true, value: {} }
      }
    })
    const result = makeResult()
    const run = {
      id: 'run-9',
      trigger: 'scheduled' as const,
      createdAt: 1_700_000_000_000,
      outputSnapshot: {
        format: 'plain_text' as const,
        content: 'Report body',
        capturedAt: 1,
        truncated: false
      },
      delivery: {
        target: 'channel',
        state: 'failed' as const,
        postId: 'run-9',
        at: 1,
        error: "couldn't be posted"
      }
    }
    const completion = await redeliverBotRunResult(h.deps, {
      automation: result.automation,
      run,
      bot: BOT,
      sessionId: result.sessionId
    })
    expect(completion.status).toBe('completed')
    expect(completion.delivery).toMatchObject({ target: 'channel', state: 'sent', postId: 'run-9' })
    expect(postIds).toEqual(['run-9'])
    expect(h.notices).toHaveLength(0)
  })

  it('fails without a recorded artifact instead of posting an empty result', async () => {
    const h = harness()
    const result = makeResult()
    const completion = await redeliverBotRunResult(h.deps, {
      automation: result.automation,
      run: { id: 'run-10', trigger: 'scheduled', createdAt: 1, outputSnapshot: null },
      bot: BOT
    })
    expect(completion.status).toBe('dispatch_failed')
    expect(completion.delivery?.state).toBe('failed')
  })
})
