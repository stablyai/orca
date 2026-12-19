import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionModelOption } from '../../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { preambleDispatchState } from '../../../structured-workers/orchestration-structured-worker-session'
import type { WorkerStructuredSession } from '../placement/worker-surface-factory'
import { sanitizeWarningModelLabel, workerModelNotFoundStartWarning } from './worker-model-warning'

function mockSession(models: readonly AgentSessionModelOption[]): WorkerStructuredSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only read identity.sessionId and host.deps.modelCatalog.peek.
  return {
    identity: { sessionId: 'sess-1' },
    host: {
      deps: { modelCatalog: { peek: (_id: string, v?: boolean) => (v ? { models } : null) } }
    }
  } as unknown as WorkerStructuredSession
}

const OTHER = mockSession([{ id: 'other', label: 'Other', isDefault: true, efforts: [] }])
const AGY = mockSession([
  { id: 'gemini-4-neon', label: 'Neon', isDefault: true, efforts: [{ value: 'high', label: 'H' }] }
])
const unavail = (extra?: Record<string, unknown>) =>
  new OrchestrationError('dispatch_preamble_undelivered', 'x', {
    failureKind: 'modelUnavailable',
    ...extra
  })
const rej = (msg: string) =>
  new OrchestrationError('dispatch_preamble_undelivered', msg, {
    failureKind: 'providerRejected'
  })
const run = (
  agent: 'claude' | 'claude-agent-teams' | 'codex' | 'antigravity' | 'omp' | 'opencode',
  requestedModel: string,
  error: unknown,
  structuredSession: WorkerStructuredSession | null = null,
  requestedEffort: string | null = null
) =>
  workerModelNotFoundStartWarning({
    error,
    structuredSession,
    agent,
    requestedModel,
    requestedEffort
  })

describe('worker model-not-found warnings', () => {
  it('propagates typed failure data in preambleDispatchState and tolerates missing facts', () => {
    const base = {
      clientMessageId: 'm1',
      fence: 1,
      payloadFingerprint: 'fp',
      dispatchState: 'rejected' as const,
      providerItemId: null,
      reason: 'rejected',
      submittedAt: 1,
      resolvedAt: 1
    }
    const read = (rejection?: ReturnType<typeof agentSessionFailureFact>) => {
      try {
        preambleDispatchState(rejection ? { ...base, rejection } : base)
      } catch (e) {
        return e instanceof OrchestrationError ? e.data : undefined
      }
      return 'no-throw'
    }
    const fact = agentSessionFailureFact('modelUnavailable', {
      detail: providerDiagnostic('omp/new', 'log'),
      agentUpdate: '18.1.9'
    })
    expect(read(fact)).toEqual({
      failureKind: 'modelUnavailable',
      agentUpdate: '18.1.9',
      failureDetail: 'omp/new'
    })
    expect(read()).toBeUndefined()
  })

  it('warns on modelUnavailable and strict model-not-found providerRejected', () => {
    expect(run('claude', 'claude-fable-5-2', unavail(), OTHER)).toContain(
      'could not find model claude-fable-5-2.'
    )
    expect(run('omp', 'smol', unavail(), OTHER)).toContain('OMP could not use model smol.')
    expect(run('antigravity', 'gemini-4-neon', unavail())).toContain(
      'Antigravity could not use model gemini-4-neon.'
    )
    expect(run('antigravity', 'gemini-4-neon', rej('Unknown model ID: gemini-4-neon'))).toContain(
      'could not find model gemini-4-neon.'
    )
    expect(
      run('codex', 'gpt-6.3-astra', rej("The model 'gpt-6.3-astra' does not exist."))
    ).toContain('could not find model gpt-6.3-astra.')
    expect(run('claude', 'claude-5.2', rej('model claude-5.2 not found'))).toContain(
      'could not find model claude-5.2.'
    )
  })

  it('excludes non-model errors, OMP agentUpdate, effort suffixes, and listed catalog models', () => {
    for (const msg of [
      'unknown model option',
      'invalid model parameter',
      'Unknown model ID: insufficient permissions',
      'Unknown model ID: foo (sign-in required)',
      'Model configuration file not found',
      "The model 'gpt-6.3-astra' does not exist or you do not have access to it",
      'the selected model has no max reasoning effort',
      'request rejected'
    ]) {
      expect(run('codex', 'gpt-6.3-astra', rej(msg), OTHER)).toBeUndefined()
    }
    expect(run('antigravity', 'gemini-4-neon-high', unavail(), AGY)).toBeUndefined()
    const claudeDefault = mockSession([
      {
        id: 'default',
        resolvedModel: 'claude-opus-4-6',
        label: 'Default',
        isDefault: true,
        efforts: []
      }
    ])
    expect(run('claude', 'claude-opus-4-6', unavail(), claudeDefault)).toBeUndefined()
    expect(run('claude-agent-teams', 'claude-opus-4-6', unavail(), claudeDefault)).toContain(
      'could not find model claude-opus-4-6.'
    )
    expect(run('omp', 'omp/new', unavail({ agentUpdate: '18.1.9' }))).toBeUndefined()
    expect(
      run('opencode', 'opencode/big#max', unavail({ failureDetail: 'Big (max)' }), null, 'max')
    ).toBeUndefined()
    expect(
      run('claude', 'foo', new OrchestrationError('dispatch_preamble_undelivered', 'no data'))
    ).toBeUndefined()
  })

  it('sanitizes control characters, ANSI escapes, and long model names', () => {
    const label = sanitizeWarningModelLabel(
      `\x1b[31mgpt-6.3\nforged\r\x00${'a'.repeat(300)}\x1b[0m`
    )
    expect(label).not.toMatch(/\p{Cc}/u)
    expect(label?.startsWith('gpt-6.3 forged')).toBe(true)
    expect((label ?? '').length).toBeLessThanOrEqual(121)
  })
})
