import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationPrecheckResult,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import { hiddenBotAutomationSessionIds } from '../bots/bot-hidden-automation-runs'
import { assertDeliverOnlyAutomationPolicy } from '../runtime/rpc/methods/automations/runs-in-caller-chat'
import {
  deliverOnlyContentHash,
  executeDeliverOnlyAutomation,
  type BotDeliverOnlyDependencies
} from './bot-deliver-only'
import { sanitizeDeliverOnlyText } from '../../shared/automations/deliver-only'
import {
  AutomationDispatchRefusedError,
  runAutomationLaunch
} from './dispatch/automation-launch-runner'
import { wrapGuardedDeliverOnly } from './dispatch/deliver-only-dispatch-guard'
import { buildPrecheckEnv } from './dispatch/precheck-env'

const testBot: Bot = makeTestBot({
  id: 'bot-ops',
  name: 'OpsBot',
  agent: 'claude',
  folder: 'ops',
  folderWorkspaceId: 'ws-ops',
  createdAt: 1_700_000_000_000
})

const makePrecheck = (stdout: string): AutomationPrecheckResult => ({
  command: 'check-status',
  exitCode: 0,
  timedOut: false,
  durationMs: 12,
  stdout,
  stderr: '',
  stdoutTruncated: false,
  stderrTruncated: false,
  error: null,
  startedAt: 1_700_000_000_000,
  completedAt: 1_700_000_000_012
})

const makeAutomation = (overrides: Partial<Automation> = {}): Automation => ({
  id: 'auto-1',
  name: 'Deploy Digest',
  prompt: 'Fallback prompt',
  precheck: { command: 'echo ok', timeoutSeconds: 30 },
  agentId: 'claude',
  bot: {
    botId: testBot.id,
    runsIn: 'new',
    resultsTo: { channel: 'C0EXAMPLE', ref: 'slack:T0:C0EXAMPLE' },
    deliverOnly: { enabled: true, maxLength: 200, maxPerHour: 2, fallbackToAgent: false }
  },
  projectId: '',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'ws-ops',
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY',
  dtstart: 1_700_000_000_000,
  enabled: true,
  nextRunAt: 1_700_003_600_000,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 15,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  ...overrides
})

const makeRun = (id: string, overrides: Partial<AutomationRun> = {}): AutomationRun => ({
  id,
  automationId: 'auto-1',
  title: 'Deploy Digest',
  scheduledFor: 1_700_000_000_000,
  status: 'dispatching',
  trigger: 'scheduled',
  workspaceId: 'ws-ops',
  sessionKind: 'chat',
  chatSessionId: null,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: 1_700_000_000_000,
  dispatchedAt: null,
  createdAt: 1_700_000_000_000,
  ...overrides
})

describe('deliver-only bot automations (#70732) and hidden runs (#46357)', () => {
  it('delivers precheck output to Slack without calling the agent dispatcher, and enforces dedup, length, and rate limits', async () => {
    const history: AutomationRun[] = []
    const postedBodies: unknown[] = []
    let now = 1_700_000_100_000
    const deps: BotDeliverOnlyDependencies = {
      listRuns: () => history,
      deliverToHomeChat: async () => ({ deduped: false }),
      homeOf: () => 'owner',
      postAsBot: async (_bot, body) => {
        postedBodies.push(body)
        return { ok: true, value: undefined }
      },
      cloudSignedOut: () => false,
      now: () => now
    }

    const automation = makeAutomation()
    let dispatcherCalls = 0
    const firstRun = makeRun('run-1')
    const completed = await runAutomationLaunch({
      automation,
      run: firstRun,
      target: {
        ok: true,
        cwd: '/tmp',
        bot: testBot,
        workspaceId: 'ws-ops',
        runsIn: 'new'
      },
      dispatcher: async () => {
        dispatcherCalls += 1
        throw new Error('agent dispatcher must not run for deliver-only success')
      },
      deliverOnly: (req) =>
        executeDeliverOnlyAutomation(deps, {
          automation: req.automation,
          run: req.run,
          bot: req.target.bot,
          precheckResult: req.precheckResult
        }),
      transition: (result) => {
        const next: AutomationRun = {
          ...firstRun,
          ...result,
          errorCode: result.errorCode ?? undefined,
          errorParams: result.errorParams ?? undefined,
          providerDetail: result.providerDetail ?? undefined
        }
        history.push(next)
        return { applied: true, run: Promise.resolve(next) }
      },
      runPrecheck: async () => makePrecheck('\u001b[32mRelease v2.1 deployed\u001b[0m\n'),
      markDispatchResult: async () => firstRun,
      watchRun: () => {},
      isDispatching: () => true,
      trackCompletion: () => () => {}
    })

    expect(dispatcherCalls).toBe(0)
    expect(completed.status).toBe('completed')
    expect(completed.chatSessionId).toBeNull()
    expect(completed.outputSnapshot?.content).toBe('Release v2.1 deployed')
    expect(completed.deliverOnlyHash).toBeTruthy()
    expect(postedBodies).toEqual([
      {
        postId: 'deliver-only:auto-1:run-1',
        ref: 'slack:T0:C0EXAMPLE',
        text: 'Release v2.1 deployed',
        turnFor: 'owner'
      }
    ])

    // Duplicate message within window dedupes without posting a second time or consuming quota.
    const dupRun = makeRun('run-2')
    const dupCompleted = await runAutomationLaunch({
      automation,
      run: dupRun,
      target: { ok: true, cwd: '/tmp', bot: testBot, workspaceId: 'ws-ops', runsIn: 'new' },
      dispatcher: async () => {
        dispatcherCalls += 1
        throw new Error('agent dispatcher must not run for deduped delivery')
      },
      deliverOnly: (req) =>
        executeDeliverOnlyAutomation(deps, {
          automation: req.automation,
          run: req.run,
          bot: req.target.bot,
          precheckResult: req.precheckResult
        }),
      transition: (result) => {
        const next: AutomationRun = {
          ...dupRun,
          ...result,
          errorCode: result.errorCode ?? undefined,
          errorParams: result.errorParams ?? undefined,
          providerDetail: result.providerDetail ?? undefined
        }
        history.push(next)
        return { applied: true, run: Promise.resolve(next) }
      },
      runPrecheck: async () => makePrecheck('Release v2.1 deployed'),
      markDispatchResult: async () => dupRun,
      watchRun: () => {},
      isDispatching: () => true,
      trackCompletion: () => () => {}
    })
    expect(dupCompleted.status).toBe('completed')
    expect(dupCompleted.deliverOnlyDeduped).toBe(true)
    expect(postedBodies).toHaveLength(1)
    expect(dispatcherCalls).toBe(0)

    // Length limit rejects oversized text without fallback.
    const tooLong = await executeDeliverOnlyAutomation(deps, {
      automation,
      run: makeRun('run-3'),
      bot: testBot,
      precheckResult: makePrecheck('x'.repeat(201))
    })
    expect(tooLong).toEqual({
      outcome: 'failed',
      error: 'Deliver-only message length (201) exceeds limit (200 characters).',
      allowFallback: false,
      outputSnapshot: null
    })

    // Second distinct delivery succeeds, third hits rate limit (maxPerHour = 2).
    now += 1000
    const second = await executeDeliverOnlyAutomation(deps, {
      automation,
      run: makeRun('run-4'),
      bot: testBot,
      precheckResult: makePrecheck('Release v2.2 deployed')
    })
    expect(second.outcome).toBe('completed')
    if (second.outcome === 'completed') {
      history.push(
        makeRun('run-4', {
          status: 'completed',
          dispatchedAt: now,
          deliverOnlyHash: second.deliverOnlyHash ?? undefined
        })
      )
    }
    // Third distinct delivery hits rate limit (maxPerHour = 2), while duplicate still dedupes cleanly.
    now += 1000
    const dupAtQuota = await executeDeliverOnlyAutomation(deps, {
      automation,
      run: makeRun('run-4b'),
      bot: testBot,
      precheckResult: makePrecheck('Release v2.2 deployed')
    })
    expect(dupAtQuota.outcome).toBe('completed')
    if (dupAtQuota.outcome === 'completed') {
      expect(dupAtQuota.deduped).toBe(true)
    }

    now += 1000
    const rateLimited = await executeDeliverOnlyAutomation(deps, {
      automation,
      run: makeRun('run-5'),
      bot: testBot,
      precheckResult: makePrecheck('Release v2.3 deployed')
    })
    expect(rateLimited).toEqual({
      outcome: 'failed',
      error: 'Deliver-only rate limit reached (2 deliveries per hour).',
      allowFallback: false,
      outputSnapshot: null
    })
  })

  it('delivers event-triggered deliver-only runs without starting an agent, strips OSC sequences, and keys chat hashes per bot', async () => {
    expect(
      sanitizeDeliverOnlyText('\u001b]8;;https://example.com\u0007Deploy complete\u001b]8;;\u0007')
    ).toBe('Deploy complete')

    const otherBot = makeTestBot({ id: 'bot-other', name: 'OtherBot', chatSessionId: 'chat-other' })
    expect(deliverOnlyContentHash('chat', 'Same text', testBot)).not.toBe(
      deliverOnlyContentHash('chat', 'Same text', otherBot)
    )

    // Teammate Home Chat reset produces a distinct dedup hash so the new Home Chat receives its first notice.
    const teammateBefore = makeTestBot({
      id: 'bot-shared',
      name: 'SharedBot',
      chatSessionId: 'owner-home',
      shares: [
        {
          kind: 'account',
          shareId: 'share-1',
          accountId: 'acc-teammate',
          name: 'Alex',
          email: 'alex@example.com',
          addedAt: 1_700_000_000_000,
          homeSessionId: 'teammate-home-v1'
        }
      ]
    })
    const teammateAfter = makeTestBot({
      id: 'bot-shared',
      name: 'SharedBot',
      chatSessionId: 'owner-home',
      shares: [
        {
          kind: 'account',
          shareId: 'share-1',
          accountId: 'acc-teammate',
          name: 'Alex',
          email: 'alex@example.com',
          addedAt: 1_700_000_000_000,
          homeSessionId: 'teammate-home-v2'
        }
      ]
    })
    expect(
      deliverOnlyContentHash('chat', 'Same text', teammateBefore, { accountId: 'acc-teammate' })
    ).not.toBe(
      deliverOnlyContentHash('chat', 'Same text', teammateAfter, { accountId: 'acc-teammate' })
    )

    // Truncated precheck stdout is rejected without agent fallback so tail-only output is never posted.
    const truncated = await executeDeliverOnlyAutomation(
      {
        listRuns: () => [],
        deliverToHomeChat: async () => ({ deduped: false }),
        homeOf: () => 'owner',
        postAsBot: async () => {
          throw new Error('truncated stdout must not post')
        },
        cloudSignedOut: () => false
      },
      {
        automation: makeAutomation({
          bot: {
            botId: testBot.id,
            runsIn: 'new',
            resultsTo: { channel: 'C0EXAMPLE' },
            deliverOnly: { enabled: true, fallbackToAgent: true }
          }
        }),
        run: makeRun('run-trunc'),
        bot: testBot,
        precheckResult: { ...makePrecheck('truncated tail'), stdoutTruncated: true }
      }
    )
    expect(truncated).toEqual({
      outcome: 'failed',
      error:
        'Deliver-only precheck output was truncated and exceeds the maximum length (4000 characters).',
      allowFallback: false,
      outputSnapshot: null
    })

    // Closing the launch gate during async home-chat setup aborts delivery without writing a notice.
    let gateOpen = true
    const aborted = await executeDeliverOnlyAutomation(
      {
        listRuns: () => [],
        deliverToHomeChat: async (_bot, _home, input) => {
          gateOpen = false
          return input.isOpen && !input.isOpen()
            ? { deduped: false, aborted: true }
            : { deduped: false }
        },
        homeOf: () => 'owner',
        postAsBot: async () => ({ ok: true, value: undefined }),
        cloudSignedOut: () => false
      },
      {
        automation: makeAutomation({
          bot: {
            botId: testBot.id,
            runsIn: 'new',
            resultsTo: 'chat',
            deliverOnly: { enabled: true }
          }
        }),
        run: makeRun('run-aborted'),
        bot: testBot,
        precheckResult: makePrecheck('Should abort'),
        isOpen: () => gateOpen
      }
    )
    expect(aborted).toEqual({
      outcome: 'failed',
      error: 'Automation dispatch was cancelled before delivery.',
      allowFallback: false,
      outputSnapshot: null
    })

    const posted: unknown[] = []
    let agentCalls = 0
    const eventRun = makeRun('run-event-1', { trigger: 'event' })
    const result = await runAutomationLaunch({
      automation: makeAutomation(),
      run: eventRun,
      target: { ok: true, cwd: '/tmp', bot: testBot, workspaceId: 'ws-ops', runsIn: 'new' },
      dispatcher: async () => {
        agentCalls += 1
        throw new Error('event-triggered deliver-only run must not launch agent')
      },
      deliverOnly: (req) =>
        executeDeliverOnlyAutomation(
          {
            listRuns: () => [],
            deliverToHomeChat: async () => ({ deduped: false }),
            homeOf: () => 'owner',
            postAsBot: async (_bot, body) => {
              posted.push(body)
              return { ok: true, value: undefined }
            },
            cloudSignedOut: () => false
          },
          {
            automation: req.automation,
            run: req.run,
            bot: req.target.bot,
            precheckResult: req.precheckResult
          }
        ),
      transition: (update) => ({
        applied: true,
        run: Promise.resolve({
          ...eventRun,
          ...update,
          errorCode: update.errorCode ?? undefined,
          errorParams: update.errorParams ?? undefined,
          providerDetail: update.providerDetail ?? undefined
        })
      }),
      runPrecheck: async () => makePrecheck('Event alert'),
      markDispatchResult: async () => eventRun,
      watchRun: () => {},
      isDispatching: () => true,
      trackCompletion: () => () => {}
    })
    expect(agentCalls).toBe(0)
    expect(result.status).toBe('completed')
    expect(posted).toHaveLength(1)
  })

  it('falls back to a normal agent run on delivery failure only when fallbackToAgent is enabled', async () => {
    const failingDeps: BotDeliverOnlyDependencies = {
      listRuns: () => [],
      deliverToHomeChat: async () => ({ deduped: false }),
      homeOf: () => 'owner',
      postAsBot: async () => ({ ok: false, status: 503, error: 'offline', retryAfterMs: null }),
      cloudSignedOut: () => false
    }

    const noFallback = await executeDeliverOnlyAutomation(failingDeps, {
      automation: makeAutomation(),
      run: makeRun('run-fail-1'),
      bot: testBot,
      precheckResult: makePrecheck('Alert text')
    })
    expect(noFallback.outcome).toBe('failed')
    if (noFallback.outcome === 'failed') {
      expect(noFallback.allowFallback).toBe(false)
    }

    const withFallback = makeAutomation({
      bot: {
        botId: testBot.id,
        runsIn: 'new',
        resultsTo: { channel: 'C0EXAMPLE' },
        deliverOnly: { enabled: true, fallbackToAgent: true }
      }
    })
    let fallbackCalled = 0
    await runAutomationLaunch({
      automation: withFallback,
      run: makeRun('run-fail-2'),
      target: {
        ok: true,
        cwd: '/tmp',
        bot: testBot,
        workspaceId: 'ws-ops',
        runsIn: 'new'
      },
      dispatcher: async () => {
        fallbackCalled += 1
        return {
          sessionKind: 'chat',
          workspaceId: 'ws-ops',
          terminalSessionId: null,
          chatSessionId: 'fallback-chat-1'
        }
      },
      deliverOnly: (req) =>
        executeDeliverOnlyAutomation(failingDeps, {
          automation: req.automation,
          run: req.run,
          bot: req.target.bot,
          precheckResult: req.precheckResult
        }),
      transition: (result) => ({
        applied: true,
        run: Promise.resolve({
          ...makeRun('run-fail-2'),
          ...result,
          errorCode: result.errorCode ?? undefined,
          errorParams: result.errorParams ?? undefined,
          providerDetail: result.providerDetail ?? undefined
        })
      }),
      runPrecheck: async () => makePrecheck('Alert text'),
      markDispatchResult: async () => makeRun('run-fail-2'),
      watchRun: () => {},
      isDispatching: () => true,
      trackCompletion: () => () => {}
    })
    expect(fallbackCalled).toBe(1)
  })

  it('scrubs sensitive bot/Slack/host env vars from deliver-only precheck scripts and enforces owner-only policy', async () => {
    const clean = buildPrecheckEnv(
      {
        PATH: '/usr/bin',
        ORCA_BOT_TOKEN: 'redacted-placeholder-1',
        SLACK_BOT_TOKEN: 'redacted-placeholder-2',
        SLACK_TOKEN: 'redacted-placeholder-3',
        ORCA_GITEA_TOKEN: 'redacted-placeholder-4',
        SAFE_VAR: 'keep-me'
      },
      true
    )
    expect(clean.PATH).toBe('/usr/bin')
    expect(clean.SAFE_VAR).toBe('keep-me')
    expect(clean.ORCA_BOT_TOKEN).toBeUndefined()
    expect(clean.SLACK_BOT_TOKEN).toBeUndefined()
    expect(clean.SLACK_TOKEN).toBeUndefined()
    expect(clean.ORCA_GITEA_TOKEN).toBeUndefined()

    // Admission refusal during precheck is preserved as skipped_unavailable rather than dispatch_failed.
    const refusedRun = makeRun('run-refused')
    const automation = makeAutomation()
    const refusedTarget = {
      ok: true as const,
      cwd: '/tmp',
      bot: testBot,
      workspaceId: 'ws-ops',
      runsIn: 'new' as const
    }
    const refused = await runAutomationLaunch({
      automation,
      run: refusedRun,
      target: refusedTarget,
      dispatcher: async () => {
        throw new Error('refused deliver-only run must not invoke dispatcher')
      },
      deliverOnly: wrapGuardedDeliverOnly<typeof refusedTarget>({
        automationId: automation.id,
        readLatestAutomation: () => automation,
        admitLatestTarget: () => {
          throw new AutomationDispatchRefusedError({ error: 'Bot is paused' })
        },
        deliverOnly: async () => {
          throw new Error('should not deliver when refused')
        }
      }),
      transition: (update) => ({
        applied: true,
        run: Promise.resolve({
          ...refusedRun,
          ...update,
          errorCode: update.errorCode ?? undefined,
          errorParams: update.errorParams ?? undefined,
          providerDetail: update.providerDetail ?? undefined
        })
      }),
      runPrecheck: async () => makePrecheck('Paused notice'),
      markDispatchResult: async () => refusedRun,
      watchRun: () => {},
      isDispatching: () => true,
      trackCompletion: () => () => {}
    })
    expect(refused.status).toBe('skipped_unavailable')
    expect(refused.error).toBe('Bot is paused')

    const botTarget = makeAutomation().bot
    expect(() =>
      assertDeliverOnlyAutomationPolicy({
        nextBot: botTarget,
        hasPrecheck: true,
        caller: undefined,
        context: { caller: { kind: 'desktop' } }
      })
    ).not.toThrow()

    expect(() =>
      assertDeliverOnlyAutomationPolicy({
        nextBot: botTarget,
        hasPrecheck: true,
        caller: 'orca_session_id:bot-1',
        context: { caller: { kind: 'local-cli' } }
      })
    ).toThrow(/Only the human owner/i)

    expect(() =>
      assertDeliverOnlyAutomationPolicy({
        nextBot: botTarget,
        hasPrecheck: true,
        caller: undefined,
        context: {
          caller: { kind: 'local-cli' },
          plugin: { key: 'p1', name: 'P1', assertActive: () => {} }
        }
      })
    ).toThrow(/Only the human owner/i)
  })

  it('tracks hidden automation run sessions separately from visible new-chat runs', () => {
    const hidden = makeAutomation({
      id: 'auto-hidden',
      bot: { botId: testBot.id, runsIn: 'hidden', resultsTo: 'none' }
    })
    const visible = makeAutomation({
      id: 'auto-visible',
      bot: { botId: testBot.id, runsIn: 'new', resultsTo: 'chat' }
    })
    const sessions = hiddenBotAutomationSessionIds(
      [hidden, visible],
      [
        { automationId: 'auto-hidden', chatSessionId: 'sess-hidden-1', ownsRunChat: true },
        { automationId: 'auto-hidden', chatSessionId: 'sess-reused-owner', ownsRunChat: false },
        { automationId: 'auto-visible', chatSessionId: 'sess-visible-1', ownsRunChat: true }
      ]
    )
    expect(sessions.has('sess-hidden-1')).toBe(true)
    expect(sessions.has('sess-reused-owner')).toBe(false)
    expect(sessions.has('sess-visible-1')).toBe(false)
  })
})
