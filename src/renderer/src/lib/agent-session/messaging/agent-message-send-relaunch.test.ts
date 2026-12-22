// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CreateIntentParams,
  SendParams
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AgentSessionAttachmentPathUploadResult } from '../../../../../shared/agent-session/agent-session-attachments'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  cleanupCreateMessageFixture,
  created,
  deferred,
  mocks,
  resetCreateMessageFixture,
  submission,
  target
} from '../launch/structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from '../launch/structured-agent-session-launch'
import { getStructuredAgentSessionLaunchLifecycle } from '../launch/structured-agent-session-launch-registry'
import { discardStructuredAgentSessionChatSends } from '../launch/structured-agent-session-staged-prompt'
import {
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import {
  dropStructuredAgentSessionSends,
  stopStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { UPLOAD_STALL_TIMEOUT_MS } from '@/components/native-chat/session/structured/delivery/structured-agent-session-upload-queue'
import {
  compatibilityEntry,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { resetPartialNoteImageRetriesForTests } from './partial-note-image-retry'
import { sendMessageToAgent, type StructuredNoteImageUploadDeps } from './agent-message-send'

const CREATE_REFUSAL = {
  ok: false,
  refusal: {
    code: 'agent_session_operation_invalid',
    message: 'Create failed',
    ownerVerdict: 'exited'
  }
}

const REMOTE_ENV_ID = 'env-1'
const REMOTE_HOST_ID = toRuntimeExecutionHostId(REMOTE_ENV_ID)
const REMOTE_TARGET = { kind: 'environment', environmentId: REMOTE_ENV_ID } as const
const REMOTE_OWNER = {
  kind: 'runtime-session',
  environmentId: REMOTE_ENV_ID,
  sessionId: 'sess-remote-1',
  pairingRevision: 1
} as const
const UPLOAD_TARGET = {
  environmentId: REMOTE_ENV_ID,
  sessionId: 'sess-remote-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'rt-1'
} as const

function acceptSendRpc(params: unknown) {
  const send = SendParams.parse(params)
  const clientMessageId = send.envelope.clientOperationId
  return { ok: true, value: { clientMessageId, submission: submission(clientMessageId) } }
}

function historyReply(params: unknown) {
  const sessionId =
    params &&
    typeof params === 'object' &&
    'sessionId' in params &&
    typeof params.sessionId === 'string'
      ? params.sessionId
      : 'sess-remote-1'
  const cursor = { epoch: 'epoch-1', sequence: 0 }
  return {
    ok: true,
    page: {
      sessionId,
      epoch: cursor.epoch,
      fence: 1,
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: { oldest: null, newest: null, nextCursor: cursor },
      liveCursor: cursor,
      hasOlder: false,
      hasNewer: false,
      latestTurn: null
    }
  }
}

describe('sendMessageToAgent relaunch recovery and cross-host upload lifecycle', () => {
  let restore: (() => void) | undefined

  beforeEach(() => {
    restore = resetCreateMessageFixture()
    resetPartialNoteImageRetriesForTests()
    const remoteStatus: RuntimeStatus = {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [],
      hostPlatform: 'linux'
    }
    runtimeCompatibilityChecks.set(REMOTE_ENV_ID, compatibilityEntry(remoteStatus))
  })

  afterEach(() => {
    resetPartialNoteImageRetriesForTests()
    runtimeCompatibilityChecks.clear()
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
        return acceptSendRpc(params)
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

  it('uploads zero bytes when a chat hold blocks the send slot or when relaunch create fails', async () => {
    const prepareUpload = vi.fn(async () => ({ ok: true as const, target: UPLOAD_TARGET }))
    const uploadPaths = vi.fn(async (): Promise<AgentSessionAttachmentPathUploadResult> => ({
      uploaded: [{ sourcePath: '/tmp/shot-1.png', path: '/remote/shot-1.png' }],
      skipped: [],
      failed: []
    }))
    const deps: StructuredNoteImageUploadDeps = {
      resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
      prepareUpload,
      uploadPaths
    }

    // 1. Held chat refuses before any upload begins.
    publishStructuredAgentSessionSends('sess-held', { holds: 1 })
    const heldResult = await sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: 'sess-held',
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Fix /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      deps
    )
    expect(heldResult).toEqual({ status: 'not-ready', code: 'session-send-refused' })
    expect(prepareUpload).not.toHaveBeenCalled()
    expect(uploadPaths).not.toHaveBeenCalled()
    expect(mocks.call).not.toHaveBeenCalled()
    publishStructuredAgentSessionSends('sess-held', { holds: 0 })

    // 2. Remote relaunch whose create fails uploads zero bytes and preserves notes.
    mocks.call.mockImplementation(async (_target, method) => {
      if (method === 'agentSession.create') {
        return CREATE_REFUSAL
      }
      throw new Error(`unexpected method ${method}`)
    })
    const launch = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: REMOTE_HOST_ID
    })
    await expect(launch.launchResult).rejects.toThrow()
    expect(getStructuredAgentSessionLaunchLifecycle('workspace-1', launch.sessionId)).toBe('failed')

    const failedRelaunch = await sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: launch.sessionId,
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Fix /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      deps
    )
    expect(failedRelaunch).toEqual({ status: 'not-writable', code: 'session-send-refused' })
    expect(prepareUpload).not.toHaveBeenCalled()
    expect(uploadPaths).not.toHaveBeenCalled()
    expect(getStructuredAgentSessionPendingSends(launch.sessionId)).toEqual([])
  })

  it('aborts in-flight uploads and releases the send slot when a chat stops, closes, or stalls', async () => {
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.history') {
        return historyReply(params)
      }
      if (method === 'agentSession.send') {
        return acceptSendRpc(params)
      }
      throw new Error(`unexpected method ${method}`)
    })

    // 1. Stop mid-upload aborts the upload, preserves notes, and allows subsequent sends.
    const uploadGate1 = deferred<AgentSessionAttachmentPathUploadResult>()
    let capturedRequestId1 = ''
    const abortUpload = vi.fn()
    const stopSend = sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: 'sess-abort-stop',
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Review /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: (_paths, _target, requestId) => {
          capturedRequestId1 = requestId ?? ''
          return uploadGate1.promise
        },
        abortUpload
      }
    )
    await vi.waitFor(() => expect(capturedRequestId1).not.toBe(''))
    stopStructuredAgentSessionSends('sess-abort-stop')
    await expect(stopSend).resolves.toEqual({
      status: 'not-writable',
      code: 'session-send-refused'
    })
    expect(abortUpload).toHaveBeenCalledWith(capturedRequestId1)
    expect(getStructuredAgentSessionPendingSends('sess-abort-stop')).toEqual([])
    expect(mocks.call).not.toHaveBeenCalled()

    // Subsequent send on the same chat succeeds (slot was released).
    const followup = await sendMessageToAgent({
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: 'sess-abort-stop',
        runtimeTarget: REMOTE_TARGET
      },
      prompt: 'Follow-up after stop'
    })
    expect(followup).toEqual({ status: 'sent' })

    // 2. Close (drop) mid-upload also aborts the upload and releases the slot.
    const uploadGate2 = deferred<AgentSessionAttachmentPathUploadResult>()
    let capturedRequestId2 = ''
    abortUpload.mockClear()
    const dropSend = sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: 'sess-abort-drop',
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Review /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: (_paths, _target, requestId) => {
          capturedRequestId2 = requestId ?? ''
          return uploadGate2.promise
        },
        abortUpload
      }
    )
    await vi.waitFor(() => expect(capturedRequestId2).not.toBe(''))
    dropStructuredAgentSessionSends('sess-abort-drop')
    await expect(dropSend).resolves.toEqual({
      status: 'not-writable',
      code: 'session-send-refused'
    })
    expect(abortUpload).toHaveBeenCalledWith(capturedRequestId2)
    expect(getStructuredAgentSessionPendingSends('sess-abort-drop')).toEqual([])

    // 3. Stalled upload times out, aborts, releases the slot, and does not block subsequent sends.
    const uploadGate3 = deferred<AgentSessionAttachmentPathUploadResult>()
    let capturedRequestId3 = ''
    abortUpload.mockClear()
    const stallSend = sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: 'sess-stall',
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Review /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: (_paths, _target, requestId) => {
          capturedRequestId3 = requestId ?? ''
          return uploadGate3.promise
        },
        abortUpload
      }
    )
    await vi.waitFor(() => expect(capturedRequestId3).not.toBe(''))
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS)
    await expect(stallSend).resolves.toEqual({
      status: 'not-writable',
      code: 'session-send-refused'
    })
    expect(abortUpload).toHaveBeenCalledWith(capturedRequestId3)
    expect(getStructuredAgentSessionPendingSends('sess-stall')).toEqual([])

    const afterStall = await sendMessageToAgent({
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: 'sess-stall',
        runtimeTarget: REMOTE_TARGET
      },
      prompt: 'Follow-up after stall'
    })
    expect(afterStall).toEqual({ status: 'sent' })
  })

  it('aborts in-flight relaunch upload on close and returns sent-without-all-images when uploads fail on normal and relaunch paths', async () => {
    // 1. Normal send on capable host with partial upload failure sends text + returns sent-without-all-images.
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.history') {
        return historyReply(params)
      }
      if (method === 'agentSession.send') {
        return acceptSendRpc(params)
      }
      throw new Error(`unexpected method ${method}`)
    })
    const normalPartial = await sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: 'sess-partial-normal',
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Check /tmp/shot-1.png and /tmp/shot-2.png',
        imagePaths: ['/tmp/shot-1.png', '/tmp/shot-2.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: async () => ({
          uploaded: [{ sourcePath: '/tmp/shot-1.png', path: '/remote/shot-1.png' }],
          skipped: [],
          failed: [{ sourcePath: '/tmp/shot-2.png', reason: 'network reset' }]
        })
      }
    )
    expect(normalPartial).toEqual({ status: 'sent-without-all-images' })
    const normalSendCall = mocks.call.mock.calls.find(
      ([, method]) => method === 'agentSession.send'
    )
    expect(normalSendCall).toBeDefined()
    const normalSend = SendParams.parse(normalSendCall![2])
    expect(normalSend.body.blocks).toEqual([
      {
        type: 'text',
        text: [
          'Check /remote/shot-1.png and /tmp/shot-2.png',
          '',
          'Note: Some screenshots could not be attached and their local paths above are not accessible from this host:',
          '- /tmp/shot-2.png (network reset)'
        ].join('\n')
      },
      { type: 'image-ref', path: '/remote/shot-1.png' }
    ])

    // 2. Unsupported host delivers text, keeps annotations (sent-without-all-images), and avoids re-sending on retry.
    mocks.call.mockClear()
    const unsupportedHost = await sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: 'sess-unsupported',
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Check /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: false, notice: 'Update Orca' })
      }
    )
    expect(unsupportedHost).toEqual({
      status: 'sent-without-all-images',
      code: 'host-image-upload-unsupported'
    })

    // 3. Relaunch path with upload throw still sends text with note and returns sent-without-all-images.
    let createCalls = 0
    mocks.call.mockReset()
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.create') {
        createCalls += 1
        if (createCalls === 1) {
          return CREATE_REFUSAL
        }
        return created(CreateIntentParams.parse(params))
      }
      if (method === 'agentSession.send') {
        return acceptSendRpc(params)
      }
      throw new Error(`unexpected method ${method}`)
    })
    const launchPartial = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: REMOTE_HOST_ID
    })
    await expect(launchPartial.launchResult).rejects.toThrow()
    const relaunchPartial = await sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: launchPartial.sessionId,
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Check /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: async () => {
          throw new Error('temporary host timeout')
        }
      }
    )
    expect(relaunchPartial).toEqual({ status: 'sent-without-all-images' })
    const relaunchSendCall = mocks.call.mock.calls.find(
      ([, method]) => method === 'agentSession.send'
    )
    expect(relaunchSendCall).toBeDefined()
    expect(SendParams.parse(relaunchSendCall![2]).body.blocks).toEqual([
      {
        type: 'text',
        text: [
          'Check /tmp/shot-1.png',
          '',
          'Note: Screenshots could not be attached and their local paths above are not accessible from this host:',
          '- /tmp/shot-1.png (temporary host timeout)'
        ].join('\n')
      }
    ])

    // 4. Relaunch upload closed mid-flight aborts via uploadAbort and releases slot for next send.
    let createCalls2 = 0
    mocks.call.mockReset()
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.create') {
        createCalls2 += 1
        if (createCalls2 === 1) {
          return CREATE_REFUSAL
        }
        return created(CreateIntentParams.parse(params))
      }
      if (method === 'agentSession.send') {
        return acceptSendRpc(params)
      }
      throw new Error(`unexpected method ${method}`)
    })
    const launchAbort = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: REMOTE_HOST_ID
    })
    await expect(launchAbort.launchResult).rejects.toThrow()
    const relaunchUploadGate = deferred<AgentSessionAttachmentPathUploadResult>()
    let relaunchRequestId = ''
    const abortRelaunchUpload = vi.fn()
    const relaunchClosed = sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: launchAbort.sessionId,
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Check /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: (_paths, _target, requestId) => {
          relaunchRequestId = requestId ?? ''
          return relaunchUploadGate.promise
        },
        abortUpload: abortRelaunchUpload
      }
    )
    await vi.waitFor(() => expect(relaunchRequestId).not.toBe(''))
    discardStructuredAgentSessionChatSends(launchAbort.sessionId)
    await expect(relaunchClosed).resolves.toEqual({
      status: 'not-writable',
      code: 'session-send-refused'
    })
    expect(abortRelaunchUpload).toHaveBeenCalledWith(relaunchRequestId)
    expect(getStructuredAgentSessionPendingSends(launchAbort.sessionId)).toEqual([])

    // 5. Relaunch upload that stalls aborts, releases the slot, and allows a follow-up send.
    let createCalls3 = 0
    mocks.call.mockReset()
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.create') {
        createCalls3 += 1
        if (createCalls3 === 1) {
          return CREATE_REFUSAL
        }
        return created(CreateIntentParams.parse(params))
      }
      if (method === 'agentSession.history') {
        return historyReply(params)
      }
      if (method === 'agentSession.send') {
        return acceptSendRpc(params)
      }
      throw new Error(`unexpected method ${method}`)
    })
    const launchStall = startStructuredAgentLaunch('workspace-1', 'codex', {
      requestId: createNonSecureContextUuid(),
      executionHostId: REMOTE_HOST_ID
    })
    await expect(launchStall.launchResult).rejects.toThrow()
    const stallGate = deferred<AgentSessionAttachmentPathUploadResult>()
    let stallReqId = ''
    const abortStall = vi.fn()
    const relaunchStalled = sendMessageToAgent(
      {
        worktreeId: 'workspace-1',
        target: {
          kind: 'structured-session',
          sessionId: launchStall.sessionId,
          runtimeTarget: REMOTE_TARGET
        },
        prompt: 'Check /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: (_paths, _target, requestId) => {
          stallReqId = requestId ?? ''
          return stallGate.promise
        },
        abortUpload: abortStall
      }
    )
    await vi.waitFor(() => expect(stallReqId).not.toBe(''))
    await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS)
    await expect(relaunchStalled).resolves.toEqual({
      status: 'not-writable',
      code: 'session-send-refused'
    })
    expect(abortStall).toHaveBeenCalledWith(stallReqId)
    expect(getStructuredAgentSessionPendingSends(launchStall.sessionId)).toEqual([])
    const afterRelaunchStall = await sendMessageToAgent({
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: launchStall.sessionId,
        runtimeTarget: REMOTE_TARGET
      },
      prompt: 'Follow-up after relaunch stall'
    })
    expect(afterRelaunchStall).toEqual({ status: 'sent' })
  })
})
