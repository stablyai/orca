// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { dispatchNativeChatStructuredComposerText } from '../native-chat/composer/submit/native-chat-structured-composer-dispatch'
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

const hostOutage = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock('../native-chat/host-access/use-native-chat-host-outage', () => ({
  useNativeChatHostOutage: () => hostOutage.current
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

it('passes leading paths through but refuses commands with path arguments', async () => {
  const { result } = renderHook(() =>
    useBotGroupComposerTransport({
      roomId: remoteGroup.id,
      threadId: undefined,
      group: remoteGroup,
      bots: [],
      chosen: undefined,
      onSent: vi.fn(),
      onError: vi.fn()
    })
  )
  const { dispatchCommand } = result.current.transport
  expect(await dispatchCommand('/Users/example/notes.md summarize this')).toMatchObject({
    handled: false
  })
  expect(await dispatchCommand('/compact /tmp/notes.md')).toMatchObject({
    handled: true,
    accepted: false
  })
})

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
        bots: [],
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
        bots: [],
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

  it('cleans up in-flight upload on room switch without clearing the new room pendingPost', async () => {
    const onSent = vi.fn()
    const onError = vi.fn()
    const roomBGroup: BotGroup = { ...remoteGroup, id: 'group-2', name: 'Room B' }

    let roomAControls: StructuredAgentSessionAttachmentPreparationControls | undefined
    const hangingPrepareA = vi.fn(
      (
        _input: unknown,
        _isCurrent: unknown,
        controls?: StructuredAgentSessionAttachmentPreparationControls
      ) => {
        roomAControls = controls
        return new Promise<{ text: string; attachments: { path: string; previewUri: string }[] }>(
          () => {}
        )
      }
    )
    const hangingPrepareB = vi.fn(
      () =>
        new Promise<{ text: string; attachments: { path: string; previewUri: string }[] }>(() => {})
    )

    const { result, rerender } = renderHook(
      ({ roomId, threadId, group }: { roomId: string; threadId?: string; group: BotGroup }) =>
        useBotGroupComposerTransport({
          roomId,
          threadId,
          group,
          bots: [],
          chosen: undefined,
          onSent,
          onError
        }),
      { initialProps: { roomId: remoteGroup.id, threadId: undefined, group: remoteGroup } }
    )

    let sendA!: Promise<boolean | 'queued'>
    act(() => {
      sendA = Promise.resolve(
        result.current.transport.send(
          'room A post',
          [{ id: 'img-a', path: '/Users/local/room-a.png' }],
          { prepareAttachments: hangingPrepareA }
        )
      )
    })
    expect(result.current.pendingPost?.upload).toBe('uploading')

    // Switch to Room B while Room A's upload is still in flight
    act(() => {
      rerender({ roomId: roomBGroup.id, threadId: undefined, group: roomBGroup })
    })

    expect(roomAControls?.signal?.aborted).toBe(true)
    expect(result.current.pendingPost).toBeNull()
    expect(result.current.transport.sendOut).toBe(false)

    // Start a new upload in Room B before Room A's discarded send settles
    let sendB!: Promise<boolean | 'queued'>
    act(() => {
      sendB = Promise.resolve(
        result.current.transport.send(
          'room B post',
          [{ id: 'img-b', path: '/Users/local/room-b.png' }],
          { prepareAttachments: hangingPrepareB }
        )
      )
    })

    await act(async () => {
      expect(await sendA).toBe(false)
    })

    // Room A settling must not wipe out Room B's pendingPost
    expect(result.current.pendingPost).toMatchObject({
      text: 'room B post',
      images: ['/Users/local/room-b.png'],
      upload: 'uploading'
    })
    expect(result.current.transport.sendOut).toBe(true)

    await act(async () => {
      result.current.discardPendingPost()
      await sendB
    })
  })

  it('suppresses synthetic blocked error on Discard and preserves host refusal error', async () => {
    const onSent = vi.fn()
    const onError = vi.fn()

    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: undefined,
        group: remoteGroup,
        bots: [],
        chosen: undefined,
        onSent,
        onError
      })
    )

    // Case 1: Discard while uploading must not display a synthetic error banner
    const hangingPrepare = vi.fn(
      () =>
        new Promise<{ text: string; attachments: { path: string; previewUri: string }[] }>(() => {})
    )
    const transportAtDiscard = result.current.transport
    let discardDispatch!: ReturnType<typeof dispatchNativeChatStructuredComposerText>
    act(() => {
      discardDispatch = dispatchNativeChatStructuredComposerText(
        transportAtDiscard,
        'discard me',
        [{ id: 'img-1', path: '/Users/local/staged-discard.png' }],
        [],
        { prepareAttachments: hangingPrepare }
      )
    })

    await waitFor(() => {
      expect(result.current.pendingPost?.upload).toBe('uploading')
    })

    await act(async () => {
      result.current.discardPendingPost()
      const dispatched = await discardDispatch
      transportAtDiscard.onError(dispatched.error)
      expect(dispatched.accepted).toBe(false)
    })

    expect(onError).not.toHaveBeenCalled()

    // Case 2: Host refusal (e.g. groupChangedBeforeSend) keeps its real error intact
    callBotRpcMock.mockRejectedValueOnce(new Error('groupChangedBeforeSend'))
    const preparedUpload = vi.fn(async () => ({
      text: 'stale revision post',
      attachments: [{ path: '/remote/store/uploaded.png', previewUri: '' }]
    }))
    const transportAtRefusal = result.current.transport
    let refusalDispatch!: ReturnType<typeof dispatchNativeChatStructuredComposerText>
    act(() => {
      refusalDispatch = dispatchNativeChatStructuredComposerText(
        transportAtRefusal,
        'stale revision post',
        [{ id: 'img-2', path: '/Users/local/staged-refusal.png' }],
        [],
        { prepareAttachments: preparedUpload }
      )
    })

    await act(async () => {
      const dispatched = await refusalDispatch
      transportAtRefusal.onError(dispatched.error)
      expect(dispatched.accepted).toBe(false)
    })

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith('groupChangedBeforeSend')
  })
})

describe('useBotGroupComposerTransport quoted replies', () => {
  const bot = (id: string, name: string) => makeTestBot({ id, name })

  it('addresses the quoted member, and leaves a departed one to the room default', () => {
    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: undefined,
        group: remoteGroup,
        bots: [bot('bot-1', 'Sage')],
        chosen: undefined,
        onSent: vi.fn(),
        onError: vi.fn()
      })
    )
    const { addressReply } = result.current.transport
    expect(addressReply?.('why?', 'bot-1')).toEqual({ text: '@Sage why?' })
    expect(addressReply?.('why?', 'bot-gone')).toEqual({ text: 'why?' })
    expect(addressReply?.('why?')).toEqual({ text: 'why?' })
  })
})

describe('useBotGroupComposerTransport host outage', () => {
  it('holds Send while the room host is reconnecting or offline, and releases it on reconnect', () => {
    const outage = (kind: 'reconnecting' | 'offline') => ({
      kind,
      environmentId: 'ssh:remote-1',
      hostLabel: 'Remote Mac',
      canReconnect: kind === 'offline'
    })
    hostOutage.current = outage('reconnecting')
    const { result, rerender } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: undefined,
        group: remoteGroup,
        bots: [],
        chosen: undefined,
        onSent: vi.fn(),
        onError: vi.fn()
      })
    )
    expect(result.current.transport.sendBlockedReason).toBe('Remote Mac is reconnecting…')
    hostOutage.current = outage('offline')
    rerender()
    expect(result.current.transport.sendBlockedReason).toBe('Remote Mac is offline')
    hostOutage.current = null
    rerender()
    expect(result.current.transport.sendBlockedReason).toBeUndefined()
  })

  it('reports a plain-text submission once it is admitted, before the send settles', async () => {
    const onSent = vi.fn()
    const onSubmitted = vi.fn()
    let resolveSend: ((value: unknown) => void) | null = null
    callBotRpcMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSend = resolve
        })
    )
    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: undefined,
        group: remoteGroup,
        bots: [],
        chosen: undefined,
        onSent,
        onError: vi.fn(),
        onSubmitted
      })
    )

    let sendPromise!: Promise<boolean | 'queued'>
    act(() => {
      sendPromise = Promise.resolve(result.current.transport.send('plain text', [], undefined))
    })
    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(onSent).not.toHaveBeenCalled()

    await act(async () => {
      resolveSend?.({ message: makeServerMessage('sent-1', 'plain text', []) })
      await sendPromise
    })
    expect(await sendPromise).toBe(true)
    expect(onSubmitted).toHaveBeenCalledTimes(1)
  })

  it('does not report a submission the transport rejects before sending', async () => {
    const onSubmitted = vi.fn()
    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: remoteGroup.id,
        threadId: undefined,
        group: undefined,
        bots: [],
        chosen: undefined,
        onSent: vi.fn(),
        onError: vi.fn(),
        onSubmitted
      })
    )
    let ok: boolean | 'queued' = true
    await act(async () => {
      ok = await result.current.transport.send('plain text', [], undefined)
    })
    expect(ok).toBe(false)
    expect(onSubmitted).not.toHaveBeenCalled()
  })
})
