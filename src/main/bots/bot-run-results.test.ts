import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { normalizeLoadedAutomationRuns } from '../persistence/loading-store/profile-loading/normalize-loaded-state-collections'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { OwnerNotice } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import type { AutomationResultNote } from '../../shared/bots/bot-automation-result-note'
import { makeTestBot } from './bot.test-fixture'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions
} from '../automations/bot-automation-launch'
import { createAutomationLaunchGate } from '../automations/launch/automation-launch-gate'
import type { Automation } from '../../shared/automations/automation-definition'
import { parseAgentSessionOperationTimestamp } from '../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { automationRunOperationId } from '../automations/launch/automation-run-operation'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'
import { redeliverBotRunResult } from './bot-run-result-redeliver'

const NOTICE =
  "This run's message was answered together with another message, so its result wasn't posted."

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

describe('a run answered together with another message', () => {
  it('completes: its prompt was handled in the turn that answered it', async () => {
    const completion = await deliverBotRunResult(
      {} as BotRunDeliveryDependencies,
      {
        ended: { unavailable: 'shared' }
      } as BotRunResult
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null, error: NOTICE })
  })

  it('reads as completed when an older build stored it as failed', () => {
    const run = {
      id: 'r1',
      automationId: 'a1',
      runNumber: 25,
      status: 'dispatch_failed',
      error: NOTICE,
      createdAt: 1,
      scheduledFor: 1
    } as AutomationRun
    const other = { ...run, id: 'r2', runNumber: 26, error: 'Could not start.' }
    let saved = false
    const runs = normalizeLoadedAutomationRuns(
      { automationRuns: [run, other] } as PersistedState,
      () => (saved = true)
    )
    expect(runs.map((r) => r.status)).toEqual(['completed', 'dispatch_failed'])
    expect(saved).toBe(true)
  })
})

describe('deliverBotRunResult status table', () => {
  type Case = {
    name: string
    result: BotRunResult
    deps?: Partial<BotRunDeliveryDependencies>
    status: 'completed' | 'dispatch_failed'
    alert: boolean
    homeNote: 'couldNotFinish' | 'finished' | null
    errorMatch?: RegExp
  }

  const cases: Case[] = [
    {
      name: 'empty reply to Slack channel',
      result: makeResult({ ended: { outcome: 'success', message: '   ' } }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /no message to deliver/
    },
    {
      name: 'empty reply to Linear issue',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: { linearIssue: 'STA-1' }, letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish'
    },
    {
      name: 'empty reply to thread',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'thread', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish'
    },
    {
      name: 'empty reply to Chat from new conversation',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish'
    },
    {
      name: 'postFailed on channel',
      result: makeResult(),
      deps: {
        postAsBot: async () => ({ ok: false, status: 500, error: 'boom', retryAfterMs: null })
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /couldn't be posted/
    },
    {
      name: 'cloudOff on channel',
      result: makeResult(),
      deps: { postAsBot: () => null },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /Orca Cloud isn't connected/
    },
    {
      name: 'signedOut on channel',
      result: makeResult(),
      deps: { cloudSignedOut: () => true },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /Not posted to Slack/
    },
    {
      name: 'chatFailed when sending to Chat',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: true }
      }),
      deps: {
        sendToChat: async () => {
          throw new Error('chat down')
        }
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /couldn't be sent to the bot's Chat/
    },
    {
      name: 'noteToChat failed when leaving finished note',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false }
      }),
      deps: {
        noteToChat: async () => {
          throw new Error('journal down')
        }
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: null,
      errorMatch: /couldn't be added to the bot's Chat/
    },
    {
      name: 'notInThread when event run missed its thread',
      result: makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
        run: { id: 'run-1', trigger: 'event' },
        target: { runsIn: 'new', resultsTo: 'none', letBotReact: false }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /didn't link this event to a thread/
    },
    {
      name: 'postFailed on threadPost',
      result: makeResult({
        target: {
          runsIn: 'new',
          resultsTo: 'thread',
          letBotReact: false,
          threadPost: { source: 'slack', externalId: 'T1' }
        }
      }),
      deps: {
        replyInThread: async () => ({ ok: false, status: 503, error: 'down', retryAfterMs: null })
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /couldn't be posted/
    },
    {
      name: 'backgroundTimedOut',
      result: makeResult({
        ended: { outcome: 'success', message: 'Still working...', backgroundTimedOut: true }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /Background work did not finish within 30 minutes/
    },
    {
      name: 'non-delivery in runsIn chat alerts without Home Chat note',
      result: makeResult({
        target: { runsIn: 'chat', resultsTo: { channel: 'C123' }, letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: null
    },
    {
      name: 'quiet marker (NO_REPLY) completes silently',
      result: makeResult({ ended: { outcome: 'success', message: 'NO_REPLY' } }),
      status: 'completed',
      alert: false,
      homeNote: null
    },
    {
      name: 'resultsTo none with empty reply completes silently',
      result: makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'none' } },
        target: { runsIn: 'new', resultsTo: 'none', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'completed',
      alert: false,
      homeNote: null
    },
    {
      name: 'owner delivery succeeds even when Orca Cloud is signed out',
      result: makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'owner' } },
        target: { runsIn: 'new', resultsTo: 'owner', letBotReact: false }
      }),
      deps: { cloudSignedOut: () => true },
      status: 'completed',
      alert: false,
      homeNote: null
    },
    {
      name: 'owner delivery failure fails the run and alerts owner',
      result: makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'owner' } },
        target: { runsIn: 'new', resultsTo: 'owner', letBotReact: false }
      }),
      deps: {
        postToOwner: async () => ({
          ok: false,
          reason: 'no_owner_connector',
          message: 'No paired owner DM is connected.'
        })
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /No paired owner DM is connected/
    },
    {
      name: 'runsIn chat with resultsTo chat and empty reply completes silently',
      result: makeResult({
        target: { runsIn: 'chat', resultsTo: 'chat', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'completed',
      alert: false,
      homeNote: null
    }
  ]

  it.each(cases)(
    '$name',
    async ({ result, deps: depOverrides, status, alert, homeNote, errorMatch }) => {
      const h = harness(depOverrides)
      const completion = await deliverBotRunResult(h.deps, result)
      expect(completion.status).toBe(status)
      if (errorMatch) {
        expect(completion.error).toMatch(errorMatch)
      }
      if (alert) {
        expect(h.notices).toHaveLength(1)
        expect(h.notices[0]).toMatchObject({
          title: "Ada couldn't finish",
          body: '"Morning check" couldn\'t deliver its result.'
        })
        expect(h.notices[0]?.phone).toBeUndefined()
      } else {
        expect(h.notices).toHaveLength(0)
      }
      if (homeNote) {
        expect(h.notes).toHaveLength(1)
        expect(h.notes[0]?.outcome).toBe(homeNote)
      } else {
        expect(h.notes).toHaveLength(0)
      }
    }
  )

  it('reconciles a released run session as failed when delivery fails despite a successful turn', async () => {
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
    const dispatch = createBotAutomationDispatcher(sessions, {
      watch: async () => ({
        next: async () => ({ outcome: 'success', message: 'Report ready.' }),
        dispose: () => {}
      }),
      deliver: (result) => deliverBotRunResult(h.deps, result),
      couldNotStart: () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomationDispatcher reads only these automation fields.
    const automation = {
      id: 'auto-1',
      name: 'Morning check',
      prompt: 'Check status.',
      enabled: true,
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C123' } }
    } as Automation
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomationDispatcher reads only these run fields.
    const run = {
      id: 'run-1',
      trigger: 'scheduled',
      title: 'Morning check',
      scheduledFor: 100
    } as AutomationRun
    const launched = await dispatch({
      automation,
      run,
      target: { ok: true, cwd: '/', bot: BOT, workspaceId: 'w1', runsIn: 'new' },
      gate: createAutomationLaunchGate(() => true)
    })
    const completion = await launched.completion
    expect(completion?.status).toBe('dispatch_failed')
    expect(released).toEqual([{ succeeded: false }])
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
