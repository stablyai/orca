import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from './structured-agent-session-prompt-response'

function findMethod(name: 'agentSession.respondToApproval' | 'agentSession.respondToQuestion') {
  const method = STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing method ${name}`)
  }
  return method
}

function makeCtx(overrides: Partial<RpcContext> = {}): RpcContext {
  const respondToPrompt = vi.fn().mockResolvedValue({ ok: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises prompt-response caller gating.
  return {
    caller: { kind: 'desktop' },
    runtime: {
      getStructuredSessionHost: () => ({ respondToPrompt })
    },
    ...overrides
  } as unknown as RpcContext
}

describe('structured-agent-session prompt response person gate', () => {
  it('rejects local-cli, plugin, and paired agent callers for approval and question responses', async () => {
    const approval = findMethod('agentSession.respondToApproval')
    const question = findMethod('agentSession.respondToQuestion')
    const approvalParams = { envelope: { sessionId: 's1' }, requestId: 'r1', decision: 'allow' }
    const questionParams = { envelope: { sessionId: 's1' }, requestId: 'r1', answers: {} }

    for (const ctx of [
      makeCtx({ caller: { kind: 'local-cli' } }),
      makeCtx({
        caller: { kind: 'desktop' },
        plugin: { id: 'p1', permissions: new Set() } as never
      }),
      makeCtx({
        caller: { kind: 'paired-device', deviceId: 'd1', agent: true },
        clientKind: 'runtime'
      })
    ]) {
      await expect(approval.handler(approvalParams as never, ctx)).rejects.toThrow(
        'Only a person using Orca desktop or mobile can answer agent session prompts.'
      )
      await expect(question.handler(questionParams as never, ctx)).rejects.toThrow(
        'Only a person using Orca desktop or mobile can answer agent session prompts.'
      )
    }
  })

  it('allows desktop and paired mobile callers past the person gate', async () => {
    const approval = findMethod('agentSession.respondToApproval')
    const params = { envelope: { sessionId: 's1' }, requestId: 'r1', decision: 'allow' }

    const desktopCtx = makeCtx({ caller: { kind: 'desktop' } })
    await expect(approval.handler(params as never, desktopCtx)).rejects.toThrow(
      'structured_agent_session_unsupported'
    )

    const mobileCtx = makeCtx({
      caller: { kind: 'paired-device', deviceId: 'm1' },
      clientKind: 'mobile'
    })
    await expect(approval.handler(params as never, mobileCtx)).rejects.toThrow(
      'structured_agent_session_unsupported'
    )
  })
})
