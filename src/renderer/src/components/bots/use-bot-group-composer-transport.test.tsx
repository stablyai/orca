// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { StructuredAgentSessionAttachmentPreparationControls } from '../native-chat/session/structured/delivery/structured-agent-session-send-slot'

const callBotRpcMock = vi.fn()
const capabilityStateMock = vi.fn(() => 'supported')

vi.mock('@/lib/bot-hosts', () => ({
  botTarget: () => ({ kind: 'remote', environmentId: 'ssh:remote-1' }),
  callBotRpc: (...args: unknown[]) => callBotRpcMock(...args)
}))

vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: (target: { kind: string; environmentId?: string }) =>
    target.kind === 'remote' ? (target.environmentId ?? null) : null
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => capabilityStateMock()
}))

vi.mock('./use-bot-host-label', () => ({
  useBotHostLabel: () => 'Remote Mac'
}))

import { useBotGroupComposerTransport } from './use-bot-group-composer-transport'

const remoteGroup: BotGroup = {
  id: 'group-1',
  hostId: 'local',
  name: 'Remote Room',
  folder: 'remote-room',
  folderWorkspaceId: 'ws-1',
  replyMode: { kind: 'mentions' },
  revision: 3,
  members: [{ botId: 'bot-1', sessionId: 'sess-1' }],
  createdAt: 1
}

function makeServerMessage(id: string, text: string, images: string[]): BotGroupMessage {
  return {
    id,
    groupId: remoteGroup.id,
    sequence: 1,
    author: { kind: 'owner' },
    text,
    images: images.map((path) => ({ path, name: path.split('/').pop() ?? path, bytes: 10 })),
    createdAt: 10,
    turns: []
  }
}

describe('useBotGroupComposerTransport staged remote uploads', () => {
  beforeEach(() => {
    callBotRpcMock.mockReset()
    capabilityStateMock.mockReturnValue('supported')
  })

  it('posts only prepared store paths and never local staged paths when prepareAttachments is provided', async () => {
    const onSent = vi.fn()
    const onError = vi.fn()
    const onSubmitted = vi.fn()
    const onSettled = vi.fn()

    let resolvePrepare:
      | ((value: { text: string; attachments: { path: string; previewUri: string }[] }) => void)
      | null = null
    const prepareAttachments = vi.fn(
      () =>
        new Promise<{ text: string; attachments: { path: string; previewUri: string }[] }>(
          (resolve) => {
            resolvePrepare = resolve
          }
        )
    )

    callBotRpcMock.mockImplementation(
      async (
        _group: BotGroup,
        _method: string,
        params: { messageId: string; text: string; images?: string[] }
      ) => ({
        message: makeServerMessage(params.messageId, params.text, params.images ?? [])
      })
    )

    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: undefined,
        group: remoteGroup,
        chosen: undefined,
        onSent,
        onError,
        onSubmitted
      })
    )

    let sendPromise!: Promise<boolean | 'queued'>
    act(() => {
      sendPromise = Promise.resolve(
        result.current.transport.send(
          'check this screenshot',
          [{ id: 'img-1', path: '/Users/local/Desktop/staged.png', previewUrl: 'blob:1' }],
          { prepareAttachments, onSettled }
        )
      )
    })

    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(result.current.transport.sendOut).toBe(true)
    expect(result.current.pendingPost).toMatchObject({
      text: 'check this screenshot',
      images: ['/Users/local/Desktop/staged.png'],
      upload: 'uploading'
    })
    expect(callBotRpcMock).not.toHaveBeenCalled()

    await act(async () => {
      resolvePrepare?.({
        text: 'check this screenshot',
        attachments: [{ path: '/remote/store/uploaded-1.png', previewUri: '' }]
      })
      await sendPromise
    })

    expect(await sendPromise).toBe(true)
    expect(callBotRpcMock).toHaveBeenCalledTimes(1)
    expect(callBotRpcMock).toHaveBeenCalledWith(
      remoteGroup,
      'bots.groups.send',
      expect.objectContaining({
        groupId: remoteGroup.id,
        revision: 3,
        images: ['/remote/store/uploaded-1.png']
      })
    )
    expect(onSettled).toHaveBeenCalledWith('recorded')
    expect(onSent).toHaveBeenCalledTimes(1)
    expect(result.current.pendingPost).toBeNull()
    expect(result.current.transport.sendOut).toBe(false)
  })

  it('marks pending post failed on upload failure, retries with same messageId, and supports discard', async () => {
    const onSent = vi.fn()
    const onError = vi.fn()
    const onSettled = vi.fn()

    // Case 1: fail then retry -> succeeds with prepared store path and same messageId
    let attempt = 0
    const prepareAttachments = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) {
        throw new Error('network dropped')
      }
      return {
        text: 'retry post',
        attachments: [{ path: '/remote/store/retried.png', previewUri: '' }]
      }
    })

    callBotRpcMock.mockImplementation(
      async (
        _group: BotGroup,
        _method: string,
        params: { messageId: string; text: string; images?: string[] }
      ) => ({
        message: makeServerMessage(params.messageId, params.text, params.images ?? [])
      })
    )

    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: 'thread-1',
        group: remoteGroup,
        chosen: undefined,
        onSent,
        onError
      })
    )

    let firstSend!: Promise<boolean | 'queued'>
    act(() => {
      firstSend = Promise.resolve(
        result.current.transport.send(
          'retry post',
          [{ id: 'img-1', path: '/Users/local/staged-retry.png' }],
          { prepareAttachments, onSettled }
        )
      )
    })

    await waitFor(() => {
      expect(result.current.pendingPost?.upload).toBe('failed')
    })
    const messageIdAtPress = result.current.pendingPost?.id
    expect(messageIdAtPress).toBeTruthy()
    expect(callBotRpcMock).not.toHaveBeenCalled()

    await act(async () => {
      result.current.retryPendingPost()
      await firstSend
    })

    expect(await firstSend).toBe(true)
    expect(prepareAttachments).toHaveBeenCalledTimes(2)
    expect(callBotRpcMock).toHaveBeenCalledTimes(1)
    expect(callBotRpcMock.mock.calls[0]![2]).toMatchObject({
      groupId: remoteGroup.id,
      threadId: 'thread-1',
      revision: 3,
      messageId: messageIdAtPress,
      images: ['/remote/store/retried.png']
    })
    expect(result.current.pendingPost).toBeNull()

    // Case 2: discard while uploading aborts the signal and resolves false so draft restores
    callBotRpcMock.mockClear()
    let capturedControls: StructuredAgentSessionAttachmentPreparationControls | undefined
    const hangingPrepare = vi.fn(
      (
        _input: unknown,
        _isCurrent: unknown,
        controls?: StructuredAgentSessionAttachmentPreparationControls
      ) => {
        capturedControls = controls
        return new Promise<{ text: string; attachments: { path: string; previewUri: string }[] }>(
          () => {}
        )
      }
    )

    let discardSend!: Promise<boolean | 'queued'>
    act(() => {
      discardSend = Promise.resolve(
        result.current.transport.send(
          'discard me',
          [{ id: 'img-2', path: '/Users/local/staged-discard.png' }],
          { prepareAttachments: hangingPrepare }
        )
      )
    })

    expect(result.current.pendingPost?.upload).toBe('uploading')

    await act(async () => {
      result.current.discardPendingPost()
      await discardSend
    })

    expect(await discardSend).toBe(false)
    expect(capturedControls?.signal?.aborted).toBe(true)
    expect(callBotRpcMock).not.toHaveBeenCalled()
    expect(result.current.pendingPost).toBeNull()
    expect(result.current.transport.sendOut).toBe(false)
  })
})
