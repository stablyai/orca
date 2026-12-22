import { remoteFileRequest } from '../../shared/file-access/remote-file-locator'
import type { RemoteFilePreviewAddress } from '../../shared/file-preview/remote-file-preview-address'
import {
  decodeMediaFileStreamFrame,
  MEDIA_FILE_STREAM_ACK_METHOD,
  MEDIA_FILE_STREAM_FRAME_BYTES,
  MEDIA_FILE_STREAM_WINDOW_BYTES,
  newMediaFileStreamId,
  readMediaFileStreamEvent,
  type MediaFileStreamVersion
} from '../../shared/file-content/media-file-stream'
import { MediaFileStreamReceiver } from '../../shared/file-content/media-file-stream-receiver'
import {
  pairingEnvironmentId,
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost
} from '../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { resolveEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import type { RemoteRuntimeTransportSubscription } from '../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { getRuntimeEnvironmentRegistryRoot } from '../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../ipc/runtime-environments/connections/runtime-environment-transport-generation'
import { runtimeEnvironmentRevisionFailure } from '../ipc/runtime-environments/requests/runtime-environment-revision-guard'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import type { RemoteMediaStream } from './remote-media-read-ahead'

const OPEN_TIMEOUT_MS = 15_000
const ACK_TIMEOUT_MS = 15_000
const UNSUPPORTED_RECHECK_MS = 10 * 60_000
// Hosts whose Orca predates the stream, so each seek doesn't ask again.
const unsupportedUntil = new Map<string, number>()

/** Streams part of a paired host's file on its own connection, acked as the player reads it. */
export async function openRemoteMediaStream(
  address: RemoteFilePreviewAddress,
  offset: number,
  length: number,
  version: MediaFileStreamVersion,
  requestSignal: AbortSignal
): Promise<RemoteMediaStream> {
  const { environmentId, expectedEnvironmentPairingRevision: revision } = address
  const hostKey = JSON.stringify([environmentId, revision])
  if ((unsupportedUntil.get(hostKey) ?? 0) > Date.now()) {
    throw new Error('This host cannot stream files.')
  }
  unsupportedUntil.delete(hostKey)
  const root = getRuntimeEnvironmentRegistryRoot()
  const machineId = pairingEnvironmentId(environmentId)
  const relayed = parseRelayedWslHostEnvironmentId(environmentId)
  const { method, params } = remoteFileRequest(address.worktree, address, 'readStream')
  const changed = runtimeEnvironmentRevisionFailure(
    await resolveEnvironment(root, machineId),
    revision,
    method
  )
  if (changed && !changed.ok) {
    throw new Error(changed.error.message)
  }
  requestSignal.throwIfAborted()

  const streamId = newMediaFileStreamId()
  const closing = new AbortController()
  let subscription: RemoteRuntimeTransportSubscription | null = null
  const stopRetirement = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
    if (retired === machineId) {
      receiver.fail(new Error('The connection to the host changed.'))
    }
  })
  const release = (): void => {
    stopRetirement()
    requestSignal.removeEventListener('abort', close)
    closing.abort()
    subscription?.close()
    subscription = null
  }
  const receiver = new MediaFileStreamReceiver({
    offset,
    length,
    bufferBytes: MEDIA_FILE_STREAM_WINDOW_BYTES,
    version,
    ack: (receivedBytes) =>
      callRuntimeEnvironment(
        root,
        environmentId,
        MEDIA_FILE_STREAM_ACK_METHOD,
        { streamId, receivedBytes },
        ACK_TIMEOUT_MS,
        revision,
        undefined,
        { signal: closing.signal }
      ),
    decodeBase64: (content) => Buffer.from(content, 'base64'),
    onFailed: release
  })
  function close(): void {
    receiver.fail(new Error('Media request cancelled'))
  }
  requestSignal.addEventListener('abort', close, { once: true })
  const hostClosed = (): void => receiver.fail(new Error('The host closed the stream.'))

  void subscribeRuntimeEnvironment(
    root,
    machineId,
    method,
    { ...params, offset, length, streamId, binaryFrames: true },
    OPEN_TIMEOUT_MS,
    {
      onEvent: (payload) => {
        if (payload.type === 'binary') {
          const frame = decodeMediaFileStreamFrame(payload.bytes)
          if (frame?.streamId === streamId) {
            receiver.data(frame.offset, frame.bytes)
          }
        } else if (payload.type === 'error') {
          receiver.fail(new Error(payload.message))
        } else if (payload.type === 'close') {
          hostClosed()
        } else if (payload.response.ok) {
          receiver.event(readMediaFileStreamEvent(payload.response.result))
        } else {
          if (payload.response.error.code === 'method_not_found') {
            unsupportedUntil.set(hostKey, Date.now() + UNSUPPORTED_RECHECK_MS)
          }
          receiver.fail(new Error(payload.response.error.message))
        }
      },
      onClose: hostClosed
    },
    () => !receiver.failed,
    closing.signal,
    undefined,
    relayed ? relayedWslExecutionHost(relayed) : undefined
  ).then(
    (opened) => {
      if (receiver.failed) {
        opened.close()
      } else {
        subscription = opened
      }
    },
    (error: unknown) => receiver.fail(asError(error))
  )

  let next = offset
  return {
    next: async () => {
      const bytes = await receiver.take(next)
      next += MEDIA_FILE_STREAM_FRAME_BYTES
      return bytes
    },
    delivered: () => receiver.delivered,
    close
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
