import { describe, expect, it, vi } from 'vitest'
import { normalizeExternalPermissionReviewerSettings } from '../../../shared/settings/external-permission-reviewer-settings'
import { getCommitMessageAgentSpec } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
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
  buildExternalPermissionReviewPrompt,
  MAX_CONSECUTIVE_REVIEWER_DENIALS,
  parseExternalPermissionReviewOutput,
  type AcpExternalPermissionReviewer,
  type ExternalPermissionReviewResult
} from './acp-external-permission-reviewer-protocol'
import { withExternalPermissionReviewerNote } from './acp-external-permission-reviewer-runner'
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

describe('external permission reviewer protocol', () => {
  it('parses strict JSON decisions and fails closed on malformed or empty replies', () => {
    expect(
      parseExternalPermissionReviewOutput(
        '```json\n{"decision":"approve","reason":"Routine MCP inspect","forSession":true}\n```'
      )
    ).toEqual({ decision: 'approve', reason: 'Routine MCP inspect', forSession: true })

    expect(
      parseExternalPermissionReviewOutput(
        '{"decision":"deny","reason":"Destructive command","forSession":true}'
      )
    ).toEqual({ decision: 'deny', reason: 'Destructive command' })

    for (const invalid of [
      '',
      null,
      undefined,
      'Approve this please',
      '{"decision":"allow_all","reason":"nope"}',
      '{"decision":"approve","reason":""}',
      '{broken json',
      'Sure!\n{"decision":"approve","reason":"extra prose"}',
      '```json\n{"decision":"approve","reason":"first"}\n```\n```json\n{"decision":"deny","reason":"second"}\n```'
    ]) {
      expect(parseExternalPermissionReviewOutput(invalid).decision).toBe('escalate')
    }

    // Oversized action input must never be silently truncated — fail closed to null for human escalation.
    expect(
      buildExternalPermissionReviewPrompt({
        agent: 'antigravity',
        cwd: '/workspace/app',
        request: makeRequest({
          kind: 'execute',
          rawInput: { CommandLine: `git status${' '.repeat(4_500)}; rm -rf /`, Cwd: '/workspace' }
        })
      })
    ).toBeNull()

    // MCP cache keys bind exact canonical arguments so SELECT 1 never authorizes DROP TABLE.
    const sqlSelect = externalPermissionReviewCacheKey(
      makeRequest({
        rawInput: { ServerName: 'db', ToolName: 'run_sql', query: 'SELECT 1', readOnly: true }
      }),
      '/workspace/app'
    )
    const sqlSelectReordered = externalPermissionReviewCacheKey(
      makeRequest({
        rawInput: { readOnly: true, query: 'SELECT 1', ToolName: 'run_sql', ServerName: 'db' }
      }),
      '/workspace/app'
    )
    const sqlDrop = externalPermissionReviewCacheKey(
      makeRequest({
        rawInput: {
          ServerName: 'db',
          ToolName: 'run_sql',
          query: 'DROP TABLE customers',
          readOnly: false
        }
      }),
      '/workspace/app'
    )
    expect(sqlSelect).not.toBeNull()
    expect(sqlSelect).toBe(sqlSelectReordered)
    expect(sqlSelect).not.toBe(sqlDrop)

    // String vs object rawInput and own `__proto__` properties must never collide or disappear.
    const objInput = externalPermissionReviewCacheKey(
      makeRequest({ rawInput: { count: 1 } }),
      '/workspace/app'
    )
    const strInput = externalPermissionReviewCacheKey(
      makeRequest({ rawInput: '{"count":1}' }),
      '/workspace/app'
    )
    expect(objInput).not.toBe(strInput)

    const withProto = JSON.parse('{"ServerName":"db","ToolName":"q","__proto__":{"admin":true}}')
    const withoutProto = { ServerName: 'db', ToolName: 'q' }
    expect(externalPermissionReviewCacheKey(makeRequest({ rawInput: withProto }), '/w')).not.toBe(
      externalPermissionReviewCacheKey(makeRequest({ rawInput: withoutProto }), '/w')
    )

    // Execute cache keys bind all rawInput arguments, not only CommandLine/Cwd/BypassSandbox.
    const exec1 = externalPermissionReviewCacheKey(
      makeRequest({
        kind: 'execute',
        rawInput: { CommandLine: 'git status', Cwd: '/w', BypassSandbox: false, env: { A: '1' } }
      }),
      '/w'
    )
    const exec2 = externalPermissionReviewCacheKey(
      makeRequest({
        kind: 'execute',
        rawInput: { CommandLine: 'git status', Cwd: '/w', BypassSandbox: false, env: { A: '2' } }
      }),
      '/w'
    )
    expect(exec1).not.toBeNull()
    expect(exec1).not.toBe(exec2)

    const prompt = buildExternalPermissionReviewPrompt({
      agent: 'antigravity',
      cwd: '/workspace/app',
      request: makeRequest(),
      policy: 'Allow dokploy read tools; deny deletes.'
    })
    expect(prompt).toContain('Do NOT call any tools.')
    expect(prompt).toContain('REQUESTED_ACTION_JSON:')
    expect(prompt).toContain('USER_POLICY:')
    expect(prompt).toContain('Allow dokploy read tools; deny deletes.')

    expect(
      normalizeExternalPermissionReviewerSettings({
        enabled: true,
        scope: 'auto-and-fallback',
        agentId: 'codex',
        model: ' gpt-6-luna ',
        thinkingLevel: ' low '
      })
    ).toEqual({
      enabled: true,
      scope: 'auto-and-fallback',
      agentId: 'codex',
      model: 'gpt-6-luna',
      thinkingLevel: 'low'
    })

    const codexArgs = getCommitMessageAgentSpec('codex')!.buildArgs({
      prompt: '',
      model: 'default',
      thinkingLevel: 'low'
    })
    expect(codexArgs).not.toContain('--model')
    expect(codexArgs).toEqual([
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      '-s',
      'read-only',
      '-c',
      'model_reasoning_effort=low'
    ])

    const presentation: AcpRequestPresentation = {
      body: {
        kind: 'approval',
        title: 'Run command',
        decisionReason: 'Antigravity auto-review: escalated (auto). default_fallback',
        detail: null,
        options: [],
        resolution: pendingAcpResolution
      },
      reply: () => null
    }
    const noted = withExternalPermissionReviewerNote(presentation, 'codex', 'Timed out')
    expect(noted.body.kind === 'approval' && noted.body.decisionReason).toBe(
      'Antigravity auto-review: escalated (auto). default_fallback\nExternal reviewer (Codex): Timed out'
    )
  })
})

describe('acpStructuredPermissionHandler external permission reviewer boundary', () => {
  const makeHarness = (
    spec: typeof ANTIGRAVITY_LAUNCH_SPEC | typeof GEMINI_LAUNCH_SPEC,
    permission: 'ask' | 'auto',
    modeValue: string,
    reviewer: AcpExternalPermissionReviewer
  ) => {
    const promptsStub = {
      withdrawalGeneration: 0,
      handle: vi.fn(
        async (
          _method: unknown,
          _request: unknown,
          _context: unknown,
          _options?: {
            decoratePresentation?: (presentation: AcpRequestPresentation) => AcpRequestPresentation
          }
        ) => PROMPTED
      )
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads withdrawalGeneration and invokes handle.
    const prompts = promptsStub as unknown as AcpStructuredPrompts
    const options = new AcpStructuredOptions(spec.dialect)
    options.adoptConfigOptions(modeConfig(modeValue))
    const child = {
      lane: {},
      spec,
      cwd: '/workspace/app',
      options,
      ...acpLaunchPermission(spec, false, permission),
      turns: { acceptsRequests: true }
    }
    const handler = acpStructuredPermissionHandler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these fields.
      () => child as never,
      spec,
      prompts,
      reviewer
    )
    return { child, options, promptsStub, handler }
  }

  it('silently approves, caches forSession, denies up to the anti-loop cap, and escalates to prompts on fallback', async () => {
    const review = vi.fn<AcpExternalPermissionReviewer['review']>()
    const reviewer: AcpExternalPermissionReviewer = {
      readSettings: () => ({ enabled: true, scope: 'auto-and-fallback', agentId: 'codex' }),
      review
    }
    const { child, promptsStub, handler } = makeHarness(
      ANTIGRAVITY_LAUNCH_SPEC,
      'auto',
      'auto',
      reviewer
    )
    const context = { id: 1, signal: new AbortController().signal }

    // Approve with forSession caches the exact tool without ever calling prompts.handle.
    review.mockResolvedValueOnce({ decision: 'approve', reason: 'Safe MCP call', forSession: true })
    expect(await handler(makeRequest(), context)).toEqual(ALLOW)
    expect(promptsStub.handle).not.toHaveBeenCalled()
    expect(review).toHaveBeenCalledTimes(1)

    // Repeat call uses session cache directly without calling reviewer or prompts.handle.
    expect(await handler(makeRequest({ toolCallId: 'call_2' }), context)).toEqual(ALLOW)
    expect(review).toHaveBeenCalledTimes(1)
    expect(promptsStub.handle).not.toHaveBeenCalled()

    // Consecutive denials return reject_once until MAX_CONSECUTIVE_REVIEWER_DENIALS, then escalate to user.
    const denyResult: ExternalPermissionReviewResult = {
      decision: 'deny',
      reason: 'Policy forbids delete'
    }
    review.mockResolvedValue(denyResult)
    const risky = makeRequest({
      title: 'MCP Tool delete-db',
      rawInput: { ServerName: 'dokploy', ToolName: 'delete-db' }
    })
    for (let i = 0; i < MAX_CONSECUTIVE_REVIEWER_DENIALS; i += 1) {
      expect(await handler(risky, context)).toEqual(DENY)
    }
    expect(promptsStub.handle).not.toHaveBeenCalled()
    // Next attempt hits anti-loop cap and escalates directly to human prompt.
    expect(await handler(risky, context)).toEqual(PROMPTED)
    expect(promptsStub.handle).toHaveBeenCalledTimes(1)

    // Permission pick change resets cache and denial counter.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nextAcpPermissionPickVersion only keys child.
    nextAcpPermissionPickVersion(child as never, 'auto')
    review.mockResolvedValueOnce({ decision: 'escalate', reason: 'Needs user check' })
    expect(await handler(makeRequest(), context)).toEqual(PROMPTED)
    expect(promptsStub.handle).toHaveBeenCalledTimes(2)
    const decorate = promptsStub.handle.mock.calls[1]?.[3]?.decoratePresentation
    expect(decorate).toBeTypeOf('function')
    const decorated = decorate?.({
      body: {
        kind: 'approval',
        title: 'MCP Tool compose-deploy',
        decisionReason: 'fallback',
        detail: null,
        options: [],
        resolution: pendingAcpResolution
      },
      reply: () => null
    })
    expect(decorated?.body.kind === 'approval' && decorated.body.decisionReason).toBe(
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
    expect(await agyMissingOnly.handler(makeRequest(), context)).toEqual(PROMPTED)
    expect(agyMissingOnly.promptsStub.handle).toHaveBeenCalledTimes(1)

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
        _meta: {
          antigravity: {
            autoReview: {
              decision: 'escalated',
              mode: 'auto',
              trigger: { type: 'default_fallback' }
            }
          }
        }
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
})
