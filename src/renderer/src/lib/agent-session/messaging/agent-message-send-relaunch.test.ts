// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CreateIntentParams,
  SendParams
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  cleanupCreateMessageFixture,
  created,
  mocks,
  resetCreateMessageFixture,
  submission,
  target
} from '../launch/structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from '../launch/structured-agent-session-launch'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import { sendMessageToAgent } from './agent-message-send'

const CREATE_REFUSAL = {
  ok: false,
  refusal: {
    code: 'agent_session_operation_invalid',
    message: 'Create failed',
    ownerVerdict: 'exited'
  }
}

describe('sendMessageToAgent relaunch recovery with image attachments', () => {
  let restore: (() => void) | undefined

  beforeEach(() => {
    restore = resetCreateMessageFixture()
  })

  afterEach(() => {
    cleanupCreateMessageFixture(restore)
  })

  it('carries prepared image attachments on create-message relaunch', async () => {
    let createCalls = 0
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.create') {
        createCalls += 1
        if (createCalls === 1) {
          return CREATE_REFUSAL
        }
        return created(CreateIntentParams.parse(params))
      }
      throw new Error(`unexpected method ${method}`)
    })

    const launch = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: 'local'
    })
    await expect(launch.launchResult).rejects.toThrow()
    expect(getStructuredAgentSessionLaunchLifecycle('workspace-1', launch.sessionId)).toBe('failed')

    const result = await sendMessageToAgent({
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: launch.sessionId,
        runtimeTarget: target
      },
      prompt: 'Fix the header spacing shown in the screenshots.',
      imagePaths: ['/tmp/shot-1.png', '/tmp/shot-2.png']
    })

    expect(result).toEqual({ status: 'sent' })
    const relaunchCreates = mocks.call.mock.calls.filter(
      ([, method]) => method === 'agentSession.create'
    )
    expect(relaunchCreates).toHaveLength(2)
    const relaunchParams = CreateIntentParams.parse(relaunchCreates[1][2])
    expect(relaunchParams.firstMessage?.body.blocks).toEqual([
      { type: 'text', text: 'Fix the header spacing shown in the screenshots.' },
      { type: 'image-ref', path: '/tmp/shot-1.png' },
      { type: 'image-ref', path: '/tmp/shot-2.png' }
    ])
  })

  it('carries prepared image attachments on post-create send when host lacks create-message', async () => {
    mocks.supports.mockResolvedValue(false)
    let createCalls = 0
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.create') {
        createCalls += 1
        if (createCalls === 1) {
          return CREATE_REFUSAL
        }
        return created(CreateIntentParams.parse(params))
      }
      if (method === 'agentSession.send') {
        const send = SendParams.parse(params)
        const clientMessageId = send.envelope.clientOperationId
        return { ok: true, value: { clientMessageId, submission: submission(clientMessageId) } }
      }
      throw new Error(`unexpected method ${method}`)
    })

    const launch = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: 'local'
    })
    await expect(launch.launchResult).rejects.toThrow()
    expect(getStructuredAgentSessionLaunchLifecycle('workspace-1', launch.sessionId)).toBe('failed')

    const result = await sendMessageToAgent({
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: launch.sessionId,
        runtimeTarget: target
      },
      prompt: 'Check the button alignment.',
      imagePaths: ['/tmp/shot-1.png']
    })

    expect(result).toEqual({ status: 'sent' })
    const sendCalls = mocks.call.mock.calls.filter(([, method]) => method === 'agentSession.send')
    expect(sendCalls).toHaveLength(1)
    const sendParams = SendParams.parse(sendCalls[0][2])
    expect(sendParams.body.blocks).toEqual([
      { type: 'text', text: 'Check the button alignment.' },
      { type: 'image-ref', path: '/tmp/shot-1.png' }
    ])
  })
})
