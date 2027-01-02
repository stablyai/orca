import { describe, expect, it } from 'vitest'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { RespondToQuestionParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import type { RpcContext } from '../../../core'
import { handleStructuredAgentSessionCreate } from '../creation/structured-agent-session-create-handler'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from './structured-agent-session-prompt-response'
import { sendStructuredAgentSessionForClient } from './structured-agent-session-send-compatibility'

const TEST_ENVELOPE = {
  sessionId: 's1',
  clientOperationId: 'op1',
  expectedRuntimeFence: 1,
  payloadFingerprint: '0'.repeat(64)
}

function findMethod<
  Name extends (typeof STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS)[number]['name']
>(name: Name) {
  const method = STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS.find(
    (
      m
    ): m is Extract<
      (typeof STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS)[number],
      { name: Name }
    > => m.name === name
  )
  if (!method) {
    throw new Error(`Missing method ${name}`)
  }
  return method
}

function makeCtx(overrides: Partial<RpcContext> = {}): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises caller gating before host lookup.
  return {
    caller: { kind: 'desktop' },
    ...overrides
  } as unknown as RpcContext
}

/** Every call other than setOption that can name a chat's permission mode. */
function permissionModeCalls(ctx: RpcContext): Promise<unknown>[] {
  const targetSelection = { agent: 'claude', permissionMode: 'full-access' as const }
  return [
    findMethod('agentSession.setTargetSelection').handler(
      { envelope: TEST_ENVELOPE, targetSelection },
      ctx
    ),
    sendStructuredAgentSessionForClient(
      {
        envelope: TEST_ENVELOPE,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
        targetSelection
      },
      ctx
    ),
    handleStructuredAgentSessionCreate(
      {
        envelope: TEST_ENVELOPE,
        agent: 'claude',
        worktree: 'id:w1',
        options: { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'full-access' }
      },
      ctx
    )
  ]
}

describe('structured-agent-session person caller gate', () => {
  it('rejects local-cli, plugin, paired agent, and orchestration callers for prompts and permissionMode', async () => {
    const approval = findMethod('agentSession.respondToApproval')
    const question = findMethod('agentSession.respondToQuestion')
    const setOption = findMethod('agentSession.setOption')
    const approvalParams = {
      envelope: TEST_ENVELOPE,
      itemId: 'item-1',
      expectedRevision: 1,
      optionId: 'allow'
    }
    const questionParams = {
      envelope: TEST_ENVELOPE,
      itemId: 'item-1',
      expectedRevision: 1,
      optionId: 'yes'
    }
    const permissionModeParams = {
      envelope: TEST_ENVELOPE,
      key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
      value: 'full-access'
    }

    for (const ctx of [
      makeCtx({ caller: { kind: 'local-cli' } }),
      makeCtx({
        caller: { kind: 'desktop' },
        plugin: { key: 'p1', name: 'Test Plugin' }
      }),
      makeCtx({
        caller: { kind: 'paired-device', deviceId: 'd1', agent: true },
        clientKind: 'runtime'
      }),
      makeCtx({
        caller: { kind: 'paired-device', deviceId: 'd1' },
        orchestrationCaller: {
          address: 'orca_session_id:00000000-0000-4000-8000-000000000001',
          orcaSessionId: createOrcaSessionId(() => '00000000-0000-4000-8000-000000000001'),
          sessionId: createOrcaSessionId(() => '00000000-0000-4000-8000-000000000001'),
          workspaceId: 'w1',
          terminalHandle: null,
          paneKey: null
        }
      })
    ]) {
      await expect(approval.handler(approvalParams, ctx)).rejects.toThrow(
        'Only a person using Orca desktop or mobile can answer agent session prompts.'
      )
      await expect(question.handler(questionParams, ctx)).rejects.toThrow(
        'Only a person using Orca desktop or mobile can answer agent session prompts.'
      )
      await expect(setOption.handler(permissionModeParams, ctx)).rejects.toThrow(
        'Only a person using Orca desktop or mobile can change agent session permission mode.'
      )
      for (const call of permissionModeCalls(ctx)) {
        await expect(call).rejects.toThrow(
          'Only a person using Orca desktop or mobile can change agent session permission mode.'
        )
      }
    }
  })

  it('allows desktop, paired mobile, and older paired desktops without person-approvals capability past the gate', async () => {
    const approval = findMethod('agentSession.respondToApproval')
    const setOption = findMethod('agentSession.setOption')
    const approvalParams = {
      envelope: TEST_ENVELOPE,
      itemId: 'item-1',
      expectedRevision: 1,
      optionId: 'allow'
    }
    const permissionModeParams = {
      envelope: TEST_ENVELOPE,
      key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
      value: 'full-access'
    }

    for (const ctx of [
      makeCtx({ caller: { kind: 'desktop' } }),
      makeCtx({ caller: { kind: 'paired-device', deviceId: 'm1' }, clientKind: 'mobile' }),
      makeCtx({
        caller: { kind: 'paired-device', deviceId: 'd-old' },
        clientKind: 'runtime',
        clientCapabilities: []
      })
    ]) {
      await expect(approval.handler(approvalParams, ctx)).rejects.toThrow(
        'structured_agent_session_unsupported'
      )
      await expect(setOption.handler(permissionModeParams, ctx)).rejects.toThrow(
        'structured_agent_session_unsupported'
      )
      for (const call of permissionModeCalls(ctx)) {
        await expect(call).rejects.not.toThrow('Only a person')
      }
    }
  })

  it('accepts multi-question answer payloads with five or more questions up to the shared cap', () => {
    const validEnvelope = {
      sessionId: 'session-1',
      clientOperationId: 'op-1',
      expectedRuntimeFence: 1,
      payloadFingerprint: '0'.repeat(64)
    }
    const buildAnswers = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        questionId: `q${index + 1}`,
        optionIds: ['o1']
      }))

    expect(
      RespondToQuestionParams.safeParse({
        envelope: validEnvelope,
        itemId: 'item-1',
        expectedRevision: 1,
        answers: buildAnswers(5)
      }).success
    ).toBe(true)

    expect(
      RespondToQuestionParams.safeParse({
        envelope: validEnvelope,
        itemId: 'item-1',
        expectedRevision: 1,
        answers: buildAnswers(65)
      }).success
    ).toBe(false)
  })
})
