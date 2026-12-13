import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionModelOption } from '../../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { preambleDispatchState } from '../../../structured-workers/orchestration-structured-worker-session'
import type { WorkerStructuredSession } from '../placement/worker-surface-factory'
import {
  formatWorkerModelNotFoundWarning,
  isModelNotFoundProviderRejection,
  sanitizeWarningModelLabel,
  workerModelNotFoundStartWarning
} from './worker-model-warning'

function mockStructuredSession(
  models: readonly (AgentSessionModelOption & { resolvedModel?: string | null })[] | null
): WorkerStructuredSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only exercise host.deps.modelCatalog.peek and identity.sessionId.
  return {
    identity: { sessionId: 'sess-1' },
    host: {
      deps: {
        modelCatalog: {
          peek: (_id: string, verifiedOnly?: boolean) =>
            verifiedOnly && models !== null ? { models } : null
        }
      }
    }
  } as unknown as WorkerStructuredSession
}

function preambleError(message: string, data?: Record<string, unknown>): OrchestrationError {
  return new OrchestrationError('dispatch_preamble_undelivered', message, data)
}

describe('preambleDispatchState typed failure data', () => {
  it('attaches failureKind, agentUpdate, and failureDetail when submission carries a failure fact', () => {
    const fact = agentSessionFailureFact('modelUnavailable', {
      detail: providerDiagnostic('omp/new-model', 'log'),
      agentUpdate: '18.1.9'
    })
    let thrown: unknown
    try {
      preambleDispatchState({
        clientMessageId: 'm1',
        fence: 1,
        payloadFingerprint: 'fp',
        dispatchState: 'rejected',
        providerItemId: null,
        reason: "OMP couldn't use omp/new-model. Update OMP to 18.1.9 or later.",
        rejection: fact,
        submittedAt: 1,
        resolvedAt: 1
      })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(OrchestrationError)
    if (!(thrown instanceof OrchestrationError)) {
      throw new Error('expected OrchestrationError')
    }
    expect(thrown.code).toBe('dispatch_preamble_undelivered')
    expect(thrown.data).toEqual({
      failureKind: 'modelUnavailable',
      agentUpdate: '18.1.9',
      failureDetail: 'omp/new-model'
    })
  })

  it('leaves data undefined when submission has no readable failure fact', () => {
    let thrown: unknown
    try {
      preambleDispatchState({
        clientMessageId: 'm2',
        fence: 1,
        payloadFingerprint: 'fp',
        dispatchState: 'rejected',
        providerItemId: null,
        reason: 'rejected without fact',
        submittedAt: 1,
        resolvedAt: 1
      })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(OrchestrationError)
    if (!(thrown instanceof OrchestrationError)) {
      throw new Error('expected OrchestrationError')
    }
    expect(thrown.data).toBeUndefined()
  })
})

describe('workerModelNotFoundStartWarning', () => {
  it('warns with definite wording on verified catalog miss + modelUnavailable', () => {
    const session = mockStructuredSession([
      { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', isDefault: true, efforts: [] }
    ])
    const warning = workerModelNotFoundStartWarning({
      error: preambleError('not delivered', {
        failureKind: 'modelUnavailable',
        failureDetail: 'claude-fable-5-2'
      }),
      structuredSession: session,
      agent: 'claude',
      requestedModel: 'claude-fable-5-2',
      requestedEffort: null
    })
    expect(warning).toBe(
      'Claude could not find model claude-fable-5-2. The user may need to update their Claude CLI.'
    )
  })

  it('uses hedged wording on ambiguous modelUnavailable when catalog is cold', () => {
    const warning = workerModelNotFoundStartWarning({
      error: preambleError('not delivered', {
        failureKind: 'modelUnavailable',
        failureDetail: 'gemini-4-neon'
      }),
      structuredSession: mockStructuredSession(null),
      agent: 'antigravity',
      requestedModel: 'gemini-4-neon',
      requestedEffort: null
    })
    expect(warning).toBe(
      'Antigravity could not use model gemini-4-neon. The user may need to update their Antigravity CLI.'
    )
  })

  it('uses hedged wording for OMP modelUnavailable even when catalog misses the role selector', () => {
    const ompSession = mockStructuredSession([
      { id: 'anthropic/claude-sonnet-4-6', label: 'Sonnet 4.6', isDefault: true, efforts: [] }
    ])
    const warning = workerModelNotFoundStartWarning({
      error: preambleError('not delivered', {
        failureKind: 'modelUnavailable',
        failureDetail: 'smol'
      }),
      structuredSession: ompSession,
      agent: 'omp',
      requestedModel: 'smol',
      requestedEffort: null
    })
    expect(warning).toBe('OMP could not use model smol. The user may need to update their OMP CLI.')
  })

  it.each([
    ['antigravity', 'gemini-4-neon', 'Unknown model ID: gemini-4-neon'],
    ['claude', 'claude-fable-5-2', 'model_not_found: claude-fable-5-2'],
    ['codex', 'gpt-6.3-astra', "The model 'gpt-6.3-astra' does not exist."],
    ['claude', 'claude-5.2', 'model claude-5.2 not found'],
    ['codex', 'gpt-6.3-astra', 'Invalid model: gpt-6.3-astra'],
    ['opencode', 'acme/new-1.2', 'unrecognized model acme/new-1.2'],
    ['pi', 'anthropic/new-5.2', 'no such model anthropic/new-5.2']
  ] as const)(
    'warns on strict model-not-found providerRejected (%s: %s)',
    (agent, model, detail) => {
      const warning = workerModelNotFoundStartWarning({
        error: preambleError(
          `The dispatch preamble was not delivered (providerRejected): ${detail}`,
          {
            failureKind: 'providerRejected',
            failureDetail: detail
          }
        ),
        structuredSession: mockStructuredSession(null),
        agent,
        requestedModel: model,
        requestedEffort: null
      })
      expect(warning).toContain(`could not find model ${model}.`)
      expect(warning).toContain('The user may need to update their')
    }
  )

  it.each([
    'unknown model option',
    'invalid model parameter',
    'Unknown model ID: insufficient permissions',
    'Unknown model ID: foo (sign-in required)',
    'Model configuration file not found',
    "The model 'gpt-6.3-astra' does not exist or you do not have access to it",
    'Model claude-fable-5-2 is not available on your current plan',
    'Model foo is not supported',
    "the chat's model could not be confirmed as foo",
    'the selected model has no max reasoning effort',
    'unsupported thinking level for model foo',
    'API key invalid for model foo',
    'permission denied for model foo',
    'Selected model ok. File not found.'
  ])('does not match excluded or non-model providerRejected: %s', (message) => {
    expect(isModelNotFoundProviderRejection(message)).toBe(false)
    const warning = workerModelNotFoundStartWarning({
      error: preambleError(message, { failureKind: 'providerRejected' }),
      structuredSession: mockStructuredSession(null),
      agent: 'codex',
      requestedModel: 'gpt-6.3-astra',
      requestedEffort: null
    })
    expect(warning).toBeUndefined()
  })

  it('ignores non-preamble errors, absent error.data, and unrelated failure kinds', () => {
    expect(
      workerModelNotFoundStartWarning({
        error: new OrchestrationError('agent_unconfigured', 'Unknown model ID: foo'),
        structuredSession: mockStructuredSession(null),
        agent: 'claude',
        requestedModel: 'foo',
        requestedEffort: null
      })
    ).toBeUndefined()

    expect(
      workerModelNotFoundStartWarning({
        error: new OrchestrationError('dispatch_preamble_undelivered', 'The task was refused: bad'),
        structuredSession: mockStructuredSession(null),
        agent: 'claude',
        requestedModel: 'foo',
        requestedEffort: null
      })
    ).toBeUndefined()

    for (const failureKind of [
      'notSignedIn',
      'usageLimitReached',
      'providerExited',
      'hostFault',
      'queueFull',
      'cancelled',
      'claudeEffortInvalid'
    ]) {
      expect(
        workerModelNotFoundStartWarning({
          error: preambleError('Unknown model ID: foo', { failureKind }),
          structuredSession: mockStructuredSession(null),
          agent: 'claude',
          requestedModel: 'foo',
          requestedEffort: null
        })
      ).toBeUndefined()
    }
  })

  it('suppresses duplicate warning when OMP modelUnavailable already carries agentUpdate', () => {
    expect(
      workerModelNotFoundStartWarning({
        error: preambleError('OMP could not use model', {
          failureKind: 'modelUnavailable',
          agentUpdate: '18.1.9',
          failureDetail: 'omp/new-model'
        }),
        structuredSession: mockStructuredSession(null),
        agent: 'omp',
        requestedModel: 'omp/new-model',
        requestedEffort: null
      })
    ).toBeUndefined()
  })

  it('vetoes warning when verified session catalog already lists the model (including aliases and leveled IDs)', () => {
    const claudeSession = mockStructuredSession([
      {
        id: 'claude-opus-5-5[1m]',
        label: 'Opus 5.5',
        isDefault: false,
        efforts: [],
        resolvedModel: 'claude-opus-5-5-20261001'
      }
    ])
    const agySession = mockStructuredSession([
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        isDefault: true,
        efforts: [{ value: 'high', label: 'High' }]
      }
    ])
    const cursorSession = mockStructuredSession([
      { id: 'default', label: 'Auto', isDefault: true, efforts: [] }
    ])

    for (const [agent, session, model] of [
      ['claude', claudeSession, 'claude-opus-5-5[1m]'],
      ['claude', claudeSession, 'claude-opus-5-5-20261001'],
      ['claude', claudeSession, 'default'],
      ['antigravity', agySession, 'gemini-4-neon-high'],
      ['antigravity', agySession, 'gemini-4-neon:high'],
      ['cursor', cursorSession, 'auto']
    ] as const) {
      expect(
        workerModelNotFoundStartWarning({
          error: preambleError('not delivered', { failureKind: 'modelUnavailable' }),
          structuredSession: session,
          agent,
          requestedModel: model,
          requestedEffort: null
        })
      ).toBeUndefined()
    }
  })

  it('vetoes effort-suffixed ACP modelUnavailable for both missing and unknown catalog statuses', () => {
    const missingCatalog = mockStructuredSession([
      { id: 'opencode/other', label: 'Other', isDefault: true, efforts: [] }
    ])
    for (const session of [missingCatalog, mockStructuredSession(null)]) {
      expect(
        workerModelNotFoundStartWarning({
          error: preambleError('not delivered', {
            failureKind: 'modelUnavailable',
            failureDetail: 'Big Model (max)'
          }),
          structuredSession: session,
          agent: 'opencode',
          requestedModel: 'opencode/big#max',
          requestedEffort: 'max'
        })
      ).toBeUndefined()
    }
  })

  it('does not trigger on opaque providerRejected even when verified catalog misses a hidden Codex model', () => {
    const codexSession = mockStructuredSession([
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true, efforts: [] }
    ])
    expect(
      workerModelNotFoundStartWarning({
        error: preambleError(
          'The dispatch preamble was not delivered (providerRejected): request rejected',
          {
            failureKind: 'providerRejected'
          }
        ),
        structuredSession: codexSession,
        agent: 'codex',
        requestedModel: 'gpt-6.2-hidden-preview',
        requestedEffort: null
      })
    ).toBeUndefined()
  })

  it('sanitizes control characters, ANSI escapes, and long model strings', () => {
    const nasty = `\x1b[31mgpt-6.3\nWarning: forged\r\x00${'a'.repeat(500)}\x1b[0m`
    const label = sanitizeWarningModelLabel(nasty)
    expect(label).toBeDefined()
    expect(label).not.toMatch(/\p{Cc}/u)
    expect(label).not.toContain('\x1b')
    expect(label!.startsWith('gpt-6.3 Warning: forged')).toBe(true)
    expect(label!.length).toBeLessThanOrEqual(121)
    expect(label!.endsWith('\u2026')).toBe(true)
    expect(formatWorkerModelNotFoundWarning(undefined, 'foo')).toBe(
      'The user may need to update their CLI to use this model.'
    )
  })
})
