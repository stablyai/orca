import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { sharedPromiseSettlementWaiters } from '../../../../src/shared/concurrency/promise-settlement-waiters'
import { AttachmentContentError } from './mobile-chat-attachment-errors'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { recomputeOn } from '../../hooks/recompute-on'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { hostStatusProbe } from '../../transport/connection/host-status-probe-operations'
import { readHostStatusReply } from '../../query/host-status-query'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import {
  attachmentTextChunkSchema,
  type AttachmentTextRead
} from '../../../../src/shared/attachment-text/attachment-text-source'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

// Match the shared wire identifier without importing the host capability aggregate into this route.
const AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY = 'native-chat.text-attachment-read.v1'

const textRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'chat-attachment.text-chunk',
    method: 'agentSessionAttachment.readTextChunk',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('attachment-text-chunk', attachmentTextChunkSchema)
  })
)

type AttachmentReaderClient = UnvalidatedRpcRequestPort &
  Pick<RpcClient, 'getState' | 'getLastConnectedAt' | 'getGeneration'>

type LiveAttachmentReaderClient = AttachmentReaderClient &
  Pick<RpcClient, 'onStateChange' | 'onConnectionPathChange'>

/** The host predates text attachment reads from a phone; the preview shows the shared update notice. */
export const TEXT_ATTACHMENT_HOST_UPDATE_ERROR =
  'This host cannot open text attachments yet. Update Orca on that host, then retry.'

function attachmentReaderEpoch(client: AttachmentReaderClient | null): string {
  if (!client) {
    return ''
  }
  return `${client.getState()}:${client.getLastConnectedAt() ?? ''}:${client.getGeneration?.() ?? ''}`
}

export function useMobileChatAttachmentReader(
  client: LiveAttachmentReaderClient | null,
  clientState: ConnectionState
): AttachmentTextRead & { connected: boolean } {
  // Read mutable client getters via external-store snapshot so React Compiler never freezes them on client identity.
  const epoch = useSyncExternalStore(
    (onStoreChange) => {
      if (!client) {
        return () => {}
      }
      const unsubState = client.onStateChange(onStoreChange)
      const unsubPath = client.onConnectionPathChange?.(onStoreChange)
      return () => {
        unsubState()
        unsubPath?.()
      }
    },
    () => attachmentReaderEpoch(client)
  )
  return useMemo(
    () =>
      recomputeOn([epoch, clientState], () =>
        Object.assign(createMobileChatAttachmentReader(client), {
          connected: clientState === 'connected' && client?.getState() === 'connected'
        })
      ),
    [client, clientState, epoch]
  )
}

/** Keeps one reader identity for paged text sources while routing each read through the latest epoch. */
export function useStableMobileChatAttachmentReader(read: AttachmentTextRead): AttachmentTextRead {
  const readRef = useRef(read)
  useLayoutEffect(() => {
    readRef.current = read
  })
  return useMemo(
    () =>
      Object.assign(
        (request: Parameters<AttachmentTextRead>[0], signal?: AbortSignal) =>
          readRef.current(request, signal),
        { assertCurrent: () => readRef.current.assertCurrent?.() }
      ),
    []
  )
}

function relayInterrupted(reply: RpcResponse): boolean {
  return (
    !reply.ok &&
    (reply.error.code === 'remote_runtime_unavailable' || reply.error.code === 'runtime_timeout')
  )
}

const READ_REFUSED =
  'Unable to read this attachment. Reconnect and try again. The file may have been removed or changed.'

async function attachmentRuntime(
  client: AttachmentReaderClient,
  assertCurrent: () => void,
  signal?: AbortSignal
): Promise<string | undefined> {
  const reply = await readHostStatusReply(client, {
    signal,
    timeoutMs: 15_000,
    failWhenDisconnected: true,
    beforeSend: assertCurrent
  })
  signal?.throwIfAborted()
  assertCurrent()
  if (relayInterrupted(reply)) {
    throw new Error('Connection changed. Retry to reopen the attachment.')
  }
  if (!reply.ok) {
    throw new AttachmentContentError(READ_REFUSED)
  }
  const host = hostStatusProbe.interpret(reply)
  if (
    !host.accepted ||
    !host.value?.capabilities?.includes(AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY)
  ) {
    throw new Error(TEXT_ATTACHMENT_HOST_UPDATE_ERROR)
  }
  return reply._meta?.runtimeId
}

export function createMobileChatAttachmentReader(
  client: AttachmentReaderClient | null
): AttachmentTextRead {
  const connectedAt = client?.getLastConnectedAt()
  const generation = client?.getGeneration?.()
  let status: ReturnType<typeof attachmentRuntime> | undefined
  const assertCurrent = () => {
    if (
      !client ||
      client.getState() !== 'connected' ||
      client.getLastConnectedAt() !== connectedAt ||
      client.getGeneration?.() !== generation
    ) {
      throw new Error('Connection changed. Retry to reopen the attachment.')
    }
  }
  return Object.assign(
    async (request: Parameters<typeof textRead.request>[1], signal?: AbortSignal) => {
      signal?.throwIfAborted()
      assertCurrent()
      if (!request.expectedSnapshot) {
        status = undefined
      }
      status ??= attachmentRuntime(client!, assertCurrent, signal)
      const pending = status
      const runtimeId = await sharedPromiseSettlementWaiters(pending)
        .wait({ signal, timeoutMs: 15_000 })
        .catch((error: unknown) => {
          // A resumed range must not inherit a canceled status probe.
          if (status === pending) {
            status = undefined
          }
          throw error
        })
      signal?.throwIfAborted()
      assertCurrent()
      const reply = await sharedPromiseSettlementWaiters(
        textRead.request(client!, request, {
          timeoutMs: 15_000,
          failWhenDisconnected: true,
          beforeSend: assertCurrent,
          signal
        })
      ).wait({ signal, timeoutMs: 15_000 })
      signal?.throwIfAborted()
      assertCurrent()
      if (relayInterrupted(reply)) {
        status = undefined
        throw new Error('Connection changed. Retry to reopen the attachment.')
      }
      if (runtimeId && reply._meta?.runtimeId !== runtimeId) {
        throw new AttachmentContentError('The attachment host changed. Close it and reopen it.')
      }
      const chunk = textRead.interpret(reply)
      if (!chunk) {
        throw new AttachmentContentError(READ_REFUSED)
      }
      return { ...chunk, runtimeId: reply._meta?.runtimeId ?? undefined }
    },
    { assertCurrent }
  )
}
