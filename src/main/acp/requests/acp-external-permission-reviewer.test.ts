import { describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { GEMINI_LAUNCH_SPEC } from '../../gemini/gemini-acp-launch-spec'
import { pendingAcpResolution, type AcpRequestPresentation } from '../acp-dialects/acp-dialect'
import type {
  RequestPermissionRequest,
  SessionConfigOption
} from '../generated/acp-protocol.generated'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'
import { nextAcpPermissionPickVersion } from '../options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { externalPermissionReviewCacheKey } from './acp-external-permission-reviewer-gate'
import {
  AcpExternalPermissionReviewContextTracker,
  observeAcpReviewToolUpdate
} from './acp-external-permission-reviewer-context'
import {
  isExternalPermissionReviewEligible,
  MAX_CONSECUTIVE_REVIEWER_DENIALS,
  type AcpExternalPermissionReviewer,
  type ExternalPermissionReviewResult
} from './acp-external-permission-reviewer-protocol'
import { acpStructuredPermissionHandler } from './acp-structured-permission-handler'
import type { AcpStructuredPrompts } from './acp-structured-prompts'

const ALLOW = { outcome: { outcome: 'selected', optionId: 'allow' } } as const
const DENY = { outcome: { outcome: 'selected', optionId: 'deny' } } as const
const PROMPTED = { outcome: { outcome: 'selected', optionId: 'prompted' } } as const
const CANCELLED = { outcome: { outcome: 'cancelled' } } as const
const CHILD_UUID = '11111111-2222-3333-4444-555555555555'
const DEFAULT_AUTO_META = {
  antigravity: {
    autoReview: { decision: 'escalated', mode: 'auto', trigger: { type: 'default_fallback' } }
  }
}

const modeConfig = (currentValue: string): SessionConfigOption[] => [
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue,
    options: ['default', 'accept-edits', 'auto', 'plan'].map((value) => ({ value, name: value }))
  }
]

function makeRequest(overrides?: {
  toolCallId?: string
  title?: string
  kind?: RequestPermissionRequest['toolCall']['kind']
  rawInput?: unknown
  options?: RequestPermissionRequest['options']
  meta?: Record<string, unknown> | null
}): RequestPermissionRequest {
  const meta = overrides && 'meta' in overrides ? overrides.meta : DEFAULT_AUTO_META
  return {
    sessionId: 'session-1',
    toolCall: {
      toolCallId: overrides?.toolCallId ?? 'call_1',
      title: overrides?.title ?? 'MCP Tool compose-deploy',
      kind: overrides?.kind ?? 'other',
      status: 'pending',
      ...(overrides && 'rawInput' in overrides
        ? { rawInput: overrides.rawInput }
        : { rawInput: { ServerName: 'dokploy', ToolName: 'compose-deploy' } })
    },
    options: overrides?.options ?? [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
    ],
    ...(meta !== null ? { _meta: meta } : {})
  }
}

describe('acpStructuredPermissionHandler external permission reviewer boundary', () => {
  const makeHarness = (
    spec: typeof ANTIGRAVITY_LAUNCH_SPEC | typeof GEMINI_LAUNCH_SPEC,
    permission: 'ask' | 'auto',
    modeValue: string,
    reviewer: AcpExternalPermissionReviewer
  ) => {
    const promptsStub = {
      withdrawalGeneration: 0,
      emitSystemNotice: vi.fn((_key: string, _text: string) => true),
      handle: vi.fn(
        async (
          _method: unknown,
          _request: unknown,
          _context: unknown,
          _options?: {
            decoratePresentation?: (presentation: AcpRequestPresentation) => AcpRequestPresentation
            onCommitted?: (response: { kind: string; optionId?: string }) => void
          }
        ) => PROMPTED
      )
    }
    const turnsStub = {
      acceptsRequests: true,
      withdrawalEpoch: 0,
      stopped: false,
      whenIdle: vi.fn((): Promise<void> => Promise.resolve()),
      withdrawnSince: vi.fn(() => null),
      holdsSteers: vi.fn(() => false),
      dispatch: vi.fn(
        (_send: { prompt: { type: string; text?: string }[] }, _mode: string) => undefined
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads withdrawalGeneration and invokes handle/emitSystemNotice.
    const prompts = promptsStub as unknown as AcpStructuredPrompts
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptConfigOptions(modeConfig(modeValue))
    const reviewContext = new AcpExternalPermissionReviewContextTracker()
    const child = {
      sessionId: 'session-1',
      lane: {},
      spec,
      cwd: '/workspace/app',
      visualsScratchFolder: '/scratch/session-1',
      reviewContext,
      options,
      ...acpLaunchPermission(spec, false, permission),
      turns: turnsStub
    }
    const handler = acpStructuredPermissionHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
      () => child as never,
      spec,
      prompts,
      reviewer
    )
    return { child, options, promptsStub, turnsStub, handler, reviewContext }
  }

  it('silently approves, caches forSession, denies up to the anti-loop cap, and escalates to prompts on fallback', async () => {
    const review = vi.fn<AcpExternalPermissionReviewer['review']>()
    const readSavedUserMessages = vi.fn(async () => [
      'Да, всё по красоте делаем. И где надо - Issue, PR и тд.'
    ])
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'auto-and-fallback', agentId: 'codex' }),
      review,
      readSavedUserMessages
    }
    const { child, promptsStub, turnsStub, handler, reviewContext } = makeHarness(
      ANTIGRAVITY_LAUNCH_SPEC,
      'auto',
      'auto',
      reviewer
    )
    const context = { id: 1, signal: new AbortController().signal }

    reviewContext.recordUserMessage({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Запускай исполнителей, делай в лучшем виде' }]
    })
    reviewContext.observeToolUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'write_pr_body',
      kind: 'edit',
      name: 'write_file',
      title: 'Write pr-mobile-terminal-bounce.md',
      status: 'completed',
      rawInput: { Path: '/scratch/session-1/pr-mobile-terminal-bounce.md' }
    })

    // Approve with forSession caches the exact tool without ever calling prompts.handle.
    review.mockResolvedValueOnce({ decision: 'approve', reason: 'Safe MCP call', forSession: true })
    expect(await handler(makeRequest(), context)).toEqual(ALLOW)
    expect(promptsStub.handle).not.toHaveBeenCalled()
    expect(review).toHaveBeenCalledTimes(1)
    expect(readSavedUserMessages).toHaveBeenCalledTimes(1)
    expect(review.mock.calls[0]?.[0].context).toEqual({
      recentUserMessages: [
        'Да, всё по красоте делаем. И где надо - Issue, PR и тд.',
        'Запускай исполнителей, делай в лучшем виде'
      ],
      recentActions: [
        {
          toolKind: 'edit',
          toolName: 'write_file',
          title: 'Write pr-mobile-terminal-bounce.md',
          status: 'completed',
          targetPaths: ['/scratch/session-1/pr-mobile-terminal-bounce.md']
        }
      ],
      recentWrittenPaths: ['/scratch/session-1/pr-mobile-terminal-bounce.md'],
      scratchFolder: '/scratch/session-1'
    })

    // Repeat call uses session cache directly without calling reviewer or prompts.handle.
    expect(await handler(makeRequest({ toolCallId: 'call_2' }), context)).toEqual(ALLOW)
    expect(review).toHaveBeenCalledTimes(1)
    expect(promptsStub.handle).not.toHaveBeenCalled()

    // Execute requests whose display title mirrors a 500–3,500 char command still delegate to the reviewer,
    // and saved journal messages are loaded at most once per session.
    const longCommand = `gh pr create -R stablyai/orca --title "Fix" --body "${'x'.repeat(800)}"`
    review.mockResolvedValueOnce({ decision: 'approve', reason: 'User requested PR creation' })
    expect(
      await handler(
        makeRequest({
          toolCallId: 'call_long_title',
          kind: 'execute',
          title: longCommand,
          rawInput: { BypassSandbox: true, CommandLine: longCommand, Cwd: '/workspace/app' }
        }),
        context
      )
    ).toEqual(ALLOW)
    expect(review).toHaveBeenCalledTimes(2)
    expect(readSavedUserMessages).toHaveBeenCalledTimes(1)
    expect(promptsStub.handle).not.toHaveBeenCalled()

    const decoratedReason = (callIndex: number, title: string) => {
      const fn = promptsStub.handle.mock.calls[callIndex]?.[3]?.decoratePresentation
      expect(fn).toBeTypeOf('function')
      const out = fn?.({
        body: {
          kind: 'approval',
          title,
          decisionReason: 'fallback',
          detail: null,
          options: [],
          resolution: pendingAcpResolution
        },
        reply: () => null
      })
      return out?.body.kind === 'approval' ? out.body.decisionReason : null
    }
    // Reviewer denials below the cap deny autonomously with a visible system notice + follow-up guidance
    // so the agent pivots and keeps working without bothering the user; hitting the cap escalates to human.
    const denyResult: ExternalPermissionReviewResult = {
      decision: 'deny',
      reason: 'Policy forbids delete',
      guidance: 'Run a read-only dry-run query instead'
    }
    review.mockResolvedValue(denyResult)
    const risky = makeRequest({
      title: 'MCP Tool delete-db',
      rawInput: { ServerName: 'dokploy', ToolName: 'delete-db' }
    })
    for (let i = 0; i < MAX_CONSECUTIVE_REVIEWER_DENIALS - 1; i += 1) {
      expect(await handler(risky, context)).toEqual(DENY)
      await Promise.resolve()
      await Promise.resolve()
    }
    expect(promptsStub.handle).not.toHaveBeenCalled()
    expect(promptsStub.emitSystemNotice).toHaveBeenCalledTimes(MAX_CONSECUTIVE_REVIEWER_DENIALS - 1)
    expect(promptsStub.emitSystemNotice.mock.calls[0]?.[1]).toContain(
      'External reviewer (Codex) blocked "MCP Tool delete-db": Policy forbids delete — Guidance: Run a read-only dry-run query instead'
    )
    expect(turnsStub.dispatch).toHaveBeenCalledTimes(MAX_CONSECUTIVE_REVIEWER_DENIALS - 1)
    expect(turnsStub.dispatch.mock.calls[0]?.[0]?.prompt?.[0]?.text).toContain(
      'Run a read-only dry-run query instead'
    )
    // Denial #MAX hits the circuit breaker and escalates to a visible blocked approval card.
    expect(await handler(risky, context)).toEqual(PROMPTED)
    expect(promptsStub.handle).toHaveBeenCalledTimes(1)
    expect(decoratedReason(0, 'MCP Tool delete-db')).toBe(
      'fallback\nExternal reviewer (Codex) blocked: Policy forbids delete'
    )
    const reviewCallsBeforeCap = review.mock.calls.length
    // Next attempt bypasses the reviewer entirely and escalates directly to human prompt.
    expect(await handler(risky, context)).toEqual(PROMPTED)
    expect(review).toHaveBeenCalledTimes(reviewCallsBeforeCap)
    expect(promptsStub.handle).toHaveBeenCalledTimes(2)

    // Permission pick change resets cache and denial counter.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only keys child.
    nextAcpPermissionPickVersion(child as never, 'auto')
    review.mockResolvedValueOnce({ decision: 'escalate', reason: 'Needs user check' })
    expect(await handler(makeRequest(), context)).toEqual(PROMPTED)
    expect(promptsStub.handle).toHaveBeenCalledTimes(3)
    expect(decoratedReason(2, 'MCP Tool compose-deploy')).toBe(
      'fallback\nExternal reviewer (Codex): Needs user check'
    )
  })

  it('covers agents without native Auto under missing-auto scope, while excluding warnings, plan mode, subagents, and aborted reviews', async () => {
    const review = vi.fn<AcpExternalPermissionReviewer['review']>(async () => ({
      decision: 'approve',
      reason: 'Safe read'
    }))
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'missing-auto', agentId: 'claude' }),
      review
    }

    // Gemini CLI has no native Auto mode, so missing-auto scope reviews its ask prompts.
    const gemini = makeHarness(GEMINI_LAUNCH_SPEC, 'ask', 'default', reviewer)
    const context = { id: 1, signal: new AbortController().signal }
    expect(await gemini.handler(makeRequest({ meta: null }), context)).toEqual(ALLOW)
    expect(gemini.promptsStub.handle).not.toHaveBeenCalled()

    // Antigravity HAS native Auto, so missing-auto scope must NOT intercept Antigravity.
    const agyMissingOnly = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', reviewer)
    review.mockClear()
    expect(
      isExternalPermissionReviewEligible({
        settings: reviewer.readSettings(),
        agent: 'antigravity',
        permission: 'auto',
        runningPermission: 'auto',
        latestPick: undefined,
        inPlanMode: false,
        request: makeRequest(),
        isDialectRequest: false,
        isSubagent: false,
        consecutiveDenials: 0
      })
    ).toBeNull()
    await agyMissingOnly.handler(makeRequest(), context)
    expect(review).not.toHaveBeenCalled()

    // Warnings (even blank), subagent calls, non-default_fallback triggers, and plan mode bypass reviewer.
    const fallbackReviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'auto-and-fallback', agentId: 'codex' }),
      review
    }
    const agy = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', fallbackReviewer)
    review.mockClear()
    for (const bypassed of [
      makeRequest({
        options: [
          {
            optionId: 'allow',
            kind: 'allow_once',
            name: 'Allow',
            _meta: { 'agy.security.warning': { message: '' } }
          },
          { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
        ]
      }),
      makeRequest({ toolCallId: `${CHILD_UUID}:sub_1` }),
      makeRequest({
        meta: {
          antigravity: {
            autoReview: {
              decision: 'escalated',
              mode: 'auto',
              trigger: { type: 'effective_grant' }
            }
          }
        }
      })
    ]) {
      expect(await agy.handler(bypassed, context)).toEqual(PROMPTED)
    }
    expect(review).not.toHaveBeenCalled()

    // Plan mode never delegates to the reviewer.
    agy.options.adoptConfigOptions(modeConfig('plan'))
    expect(await agy.handler(makeRequest(), context)).toEqual(PROMPTED)
    expect(review).not.toHaveBeenCalled()

    // Withdrawing prompts mid-review cancels cleanly instead of approving late.
    agy.options.adoptConfigOptions(modeConfig('auto'))
    let resolveReview!: (value: ExternalPermissionReviewResult) => void
    review.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReview = resolve
        })
    )
    const pending = agy.handler(makeRequest(), context)
    agy.promptsStub.withdrawalGeneration += 1
    resolveReview({ decision: 'approve', reason: 'Late approval' })
    expect(await pending).toEqual(CANCELLED)
  })

  it('invalidates cached/in-flight decisions when reviewer settings change or a deferred Ask pick is pending', async () => {
    let settings = {
      enabled: true,
      scope: 'auto-and-fallback' as const,
      agentId: 'codex',
      policy: 'v1'
    }
    const review = vi.fn<AcpExternalPermissionReviewer['review']>()
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => settings,
      review
    }
    const { child, promptsStub, handler } = makeHarness(
      ANTIGRAVITY_LAUNCH_SPEC,
      'auto',
      'auto',
      reviewer
    )
    const context = { id: 1, signal: new AbortController().signal }

    // Cache a forSession approval under policy v1.
    review.mockResolvedValueOnce({ decision: 'approve', reason: 'ok', forSession: true })
    expect(await handler(makeRequest(), context)).toEqual(ALLOW)
    expect(await handler(makeRequest({ toolCallId: 'call_2' }), context)).toEqual(ALLOW)
    expect(review).toHaveBeenCalledTimes(1)

    // Changing policy invalidates cached approval and forces a fresh review.
    settings = { ...settings, policy: 'v2' }
    review.mockResolvedValueOnce({ decision: 'escalate', reason: 're-check under v2' })
    expect(await handler(makeRequest({ toolCallId: 'call_3' }), context)).toEqual(PROMPTED)
    expect(review).toHaveBeenCalledTimes(2)

    // Disabling reviewer while a review is in flight discards late approval and falls back to human prompt.
    let resolveInFlight!: (value: ExternalPermissionReviewResult) => void
    review.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInFlight = resolve
        })
    )
    const inFlight = handler(makeRequest({ toolCallId: 'call_4' }), context)
    settings = { ...settings, enabled: false }
    resolveInFlight({ decision: 'approve', reason: 'late' })
    expect(await inFlight).toEqual(PROMPTED)
    expect(promptsStub.handle).toHaveBeenCalledTimes(2)

    // Re-enabling reviewer, a deferred Ask pick blocks delegation even while the agent still reports auto.
    settings = { ...settings, enabled: true }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only keys child.
    nextAcpPermissionPickVersion(child as never, 'ask')
    review.mockClear()
    expect(await handler(makeRequest({ toolCallId: 'call_5' }), context)).toEqual(PROMPTED)
    expect(review).not.toHaveBeenCalled()
  })

  it('never delegates or caches compatibility-repaired requests with dropped malformed fields', async () => {
    const diagnostics: string[] = []
    const degraded = readAcpPermissionRequest(
      {
        sessionId: 'acp-session-1',
        toolCall: {
          toolCallId: 'call_degraded',
          title: 'MCP Tool compose-deploy',
          kind: 12345,
          rawInput: { ServerName: 'dokploy', ToolName: 'compose-deploy' }
        },
        options: [
          { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
          { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
        ],
        _meta: DEFAULT_AUTO_META
      },
      (msg) => diagnostics.push(msg)
    )
    expect(degraded).not.toBeNull()
    expect(diagnostics.length).toBeGreaterThan(0)
    expect(externalPermissionReviewCacheKey(degraded!, '/workspace/app')).toBeNull()

    const review = vi.fn<AcpExternalPermissionReviewer['review']>()
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'auto-and-fallback', agentId: 'codex' }),
      review
    }
    const agy = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', reviewer)
    const context = { id: 1, signal: new AbortController().signal }
    expect(await agy.handler(degraded!, context)).toEqual(PROMPTED)
    expect(review).not.toHaveBeenCalled()
  })

  it('fast-paths provably read-only commands without LLM calls, deduplicates concurrent reviews, and resets denial streak on a new user turn', async () => {
    const review = vi.fn<AcpExternalPermissionReviewer['review']>()
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'auto-and-fallback', agentId: 'codex' }),
      review
    }
    const { child, handler, promptsStub, turnsStub } = makeHarness(
      ANTIGRAVITY_LAUNCH_SPEC,
      'auto',
      'auto',
      reviewer
    )
    const context = { id: 1, signal: new AbortController().signal }

    // Safe read-only git fetch bypasses LLM review completely (zero latency).
    expect(
      await handler(
        makeRequest({
          toolCallId: 'call_ro',
          kind: 'execute',
          title: 'git fetch origin master',
          rawInput: {
            CommandLine: 'git fetch origin master',
            Cwd: '/workspace/app',
            BypassSandbox: true
          }
        }),
        context
      )
    ).toEqual(ALLOW)
    expect(review).not.toHaveBeenCalled()

    // Concurrent identical requests share one in-flight review instead of spawning competing CLIs.
    let resolveConcurrent!: (value: ExternalPermissionReviewResult) => void
    review.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConcurrent = resolve
        })
    )
    const reqA = makeRequest({ toolCallId: 'call_par_1' })
    const reqB = makeRequest({ toolCallId: 'call_par_2' })
    const [pA, pB] = [handler(reqA, context), handler(reqB, context)]
    await Promise.resolve()
    resolveConcurrent({ decision: 'approve', reason: 'ok' })
    expect(await pA).toEqual(ALLOW)
    expect(await pB).toEqual(ALLOW)
    expect(review).toHaveBeenCalledTimes(1)

    // After 3 consecutive denials trip the circuit breaker, a fresh human prompt resets the streak.
    review.mockResolvedValue({ decision: 'deny', reason: 'Blocked', guidance: 'Try safer path' })
    for (let i = 0; i < MAX_CONSECUTIVE_REVIEWER_DENIALS - 1; i += 1) {
      expect(await handler(makeRequest({ toolCallId: `call_d_${i}` }), context)).toEqual(DENY)
    }
    expect(await handler(makeRequest({ toolCallId: 'call_d_trip' }), context)).toEqual(PROMPTED)
    expect(promptsStub.handle).toHaveBeenCalledTimes(1)
    const tripOptions = promptsStub.handle.mock.calls[0]?.[3]
    expect(tripOptions?.decoratePresentation).toBeDefined()
    const tripPresentation = tripOptions!.decoratePresentation!({
      body: {
        kind: 'approval',
        title: 'Run command',
        detail: null,
        options: [{ id: 'allow', label: 'Allow', intent: 'allow_once' }],
        resolution: {
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      },
      reply: () => ({ outcome: { outcome: 'cancelled' } })
    })
    expect(
      tripPresentation.body.kind === 'approval' && tripPresentation.body.decisionReason
    ).toContain('External reviewer (Codex) blocked: Blocked')

    // After the circuit breaker is already tripped, subsequent escalations carry an explicit pause note.
    expect(await handler(makeRequest({ toolCallId: 'call_d_paused' }), context)).toEqual(PROMPTED)
    const pausedOptions = promptsStub.handle.mock.calls[1]?.[3]
    const pausedPresentation = pausedOptions!.decoratePresentation!({
      body: {
        kind: 'approval',
        title: 'Run command',
        detail: null,
        options: [{ id: 'allow', label: 'Allow', intent: 'allow_once' }],
        resolution: {
          state: 'pending',
          selectedOptionId: null,
          resolvedBy: null,
          resolvedAt: null
        }
      },
      reply: () => ({ outcome: { outcome: 'cancelled' } })
    })
    expect(
      pausedPresentation.body.kind === 'approval' && pausedPresentation.body.decisionReason
    ).toContain('paused after repeated denials')

    // Manual approval commits a trusted approval entry and resets consecutiveDenials for subsequent calls.
    pausedOptions?.onCommitted?.({ kind: 'option', optionId: 'allow' })
    expect(child.reviewContext.snapshot().recentUserMessages.at(-1)).toContain(
      '[User manually approved]'
    )
    review.mockResolvedValueOnce({ decision: 'approve', reason: 'Authorized after manual allow' })
    expect(await handler(makeRequest({ toolCallId: 'call_after_manual_allow' }), context)).toEqual(
      ALLOW
    )

    // Re-trip? Also verify direct user prompt reset still works cleanly.
    child.reviewContext.recordUserMessage({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Go ahead with the safer alternative' }]
    })
    review.mockResolvedValueOnce({ decision: 'approve', reason: 'Authorized in new turn' })
    expect(await handler(makeRequest({ toolCallId: 'call_after_reset' }), context)).toEqual(ALLOW)
    expect(turnsStub.dispatch).toHaveBeenCalled()
  })

  it('keeps denial follow-up scheduled across tool_call_update status changes and suppresses it on real new activity', async () => {
    const review = vi.fn<AcpExternalPermissionReviewer['review']>(async () => ({
      decision: 'deny',
      reason: 'Unsafe push',
      guidance: 'Inspect branch status first'
    }))
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'auto-and-fallback', agentId: 'codex' }),
      review
    }
    const context = { id: 1, signal: new AbortController().signal }
    const flushFollowUp = async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    }

    const makeIdleGate = () => {
      let resolveIdle!: () => void
      const pending = new Promise<void>((resolve) => {
        resolveIdle = resolve
      })
      return { whenIdle: vi.fn(() => pending), settleTurn: () => resolveIdle() }
    }

    // 1. Registered denied call + sibling updates do not suppress follow-up.
    const first = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', reviewer)
    const firstGate = makeIdleGate()
    first.turnsStub.whenIdle = firstGate.whenIdle
    observeAcpReviewToolUpdate(first.child.reviewContext, 'sess-1', first.child.spec.dialect, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_denied',
      title: 'Push main',
      status: 'pending'
    })
    observeAcpReviewToolUpdate(first.child.reviewContext, 'sess-1', first.child.spec.dialect, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_sibling',
      title: 'Read status',
      status: 'in_progress'
    })
    const beforeDenial = first.child.reviewContext.activityGeneration
    expect(await first.handler(makeRequest({ toolCallId: 'call_denied' }), context)).toEqual(DENY)
    observeAcpReviewToolUpdate(first.child.reviewContext, 'sess-1', first.child.spec.dialect, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_denied',
      status: 'failed'
    })
    observeAcpReviewToolUpdate(first.child.reviewContext, 'sess-1', first.child.spec.dialect, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_sibling',
      status: 'completed'
    })
    expect(first.child.reviewContext.activityGeneration).toBe(beforeDenial)
    firstGate.settleTurn()
    await flushFollowUp()
    expect(first.turnsStub.dispatch).toHaveBeenCalledTimes(1)

    // 2. Unseen denied toolCallId marked denied does not suppress follow-up on tool_call or tool_call_update.
    const second = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', reviewer)
    const secondGate = makeIdleGate()
    second.turnsStub.whenIdle = secondGate.whenIdle
    const secondBefore = second.child.reviewContext.activityGeneration
    expect(await second.handler(makeRequest({ toolCallId: 'call_unseen' }), context)).toEqual(DENY)
    observeAcpReviewToolUpdate(second.child.reviewContext, 'sess-1', second.child.spec.dialect, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_unseen',
      title: 'Push main',
      status: 'pending'
    })
    observeAcpReviewToolUpdate(second.child.reviewContext, 'sess-1', second.child.spec.dialect, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_unseen',
      status: 'failed'
    })
    expect(second.child.reviewContext.activityGeneration).toBe(secondBefore)
    secondGate.settleTurn()
    await flushFollowUp()
    expect(second.turnsStub.dispatch).toHaveBeenCalledTimes(1)

    // 3a. Assistant message chunk suppresses redundant follow-up.
    const thirdA = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', reviewer)
    const thirdAGate = makeIdleGate()
    thirdA.turnsStub.whenIdle = thirdAGate.whenIdle
    expect(await thirdA.handler(makeRequest({ toolCallId: 'call_d_a' }), context)).toEqual(DENY)
    observeAcpReviewToolUpdate(thirdA.child.reviewContext, 'sess-1', thirdA.child.spec.dialect, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Continuing with a safer read-only check.' }
    })
    thirdAGate.settleTurn()
    await flushFollowUp()
    expect(thirdA.turnsStub.dispatch).not.toHaveBeenCalled()

    // 3b. Brand-new tool_call suppresses redundant follow-up.
    const thirdB = makeHarness(ANTIGRAVITY_LAUNCH_SPEC, 'auto', 'auto', reviewer)
    const thirdBGate = makeIdleGate()
    thirdB.turnsStub.whenIdle = thirdBGate.whenIdle
    expect(await thirdB.handler(makeRequest({ toolCallId: 'call_d_b' }), context)).toEqual(DENY)
    observeAcpReviewToolUpdate(thirdB.child.reviewContext, 'sess-1', thirdB.child.spec.dialect, {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_next',
      title: 'Read status',
      status: 'in_progress'
    })
    thirdBGate.settleTurn()
    await flushFollowUp()
    expect(thirdB.turnsStub.dispatch).not.toHaveBeenCalled()
  })
})
