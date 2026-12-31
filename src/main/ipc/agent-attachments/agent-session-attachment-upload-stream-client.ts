import {
  attachmentUploadConnectionChangedMessage,
  attachmentUploadConnectionClosedMessage,
  attachmentUploadHostRestartedMessage,
  attachmentUploadHostStoppedReceivingMessage,
  attachmentUploadUnexpectedReplyMessage
} from './agent-session-attachment-upload-copy'
import {
  AGENT_SESSION_ATTACHMENT_STREAM_METHOD,
  ATTACHMENT_STREAM_FRAME_BYTES,
  ATTACHMENT_STREAM_STALL_MS,
  ATTACHMENT_STREAM_WINDOW_BYTES
} from '#shared/agent-session/agent-session-attachment-upload-stream'
import { openAttachmentUploadPacer } from '#shared/agent-session/agent-session-attachment-upload-pacer'
import type { CopyTranslate } from '#shared/i18n/english-translate'
import type { AgentSessionAttachmentUploadTarget } from '#shared/agent-session/agent-session-attachments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../../runtime/environments/connections/runtime-environment-transport-generation'
import { socketProvenRevisionFailure } from '../../runtime/environments/requests/runtime-environment-revision-guard'
import { subscribeRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'

type WriteSlice = (bytes: Buffer, offset: number) => Promise<void>
export type AttachmentUploadBody = (
  writeSlice: WriteSlice,
  signal?: AbortSignal,
  streamed?: true
) => Promise<unknown>

export async function streamAgentSessionAttachmentUpload(
  context: AgentSessionAttachmentUploadTarget & {
    userDataPath: string
    signal?: AbortSignal
    translate?: CopyTranslate
  },
  uploadId: string,
  size: number,
  writeBody: AttachmentUploadBody,
  onProgress?: (written: number) => void
): Promise<void> {
  const { environmentId, userDataPath, expectedEnvironmentRuntimeId, translate } = context
  const controller = new AbortController()
  const signal = context.signal
    ? AbortSignal.any([controller.signal, context.signal])
    : controller.signal
  const fail = (message: string): void => controller.abort(new Error(message))
  const stalled = () => fail(attachmentUploadHostStoppedReceivingMessage(translate))
  const stopRetirement = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
    if (retired === environmentId) {
      fail(attachmentUploadConnectionChangedMessage(translate))
    }
  })
  const stall = setTimeout(stalled, ATTACHMENT_STREAM_STALL_MS).unref()
  let started = false
  let ended = false
  let sent = 0
  let acked = 0
  let wake: (() => void) | undefined
  const notify = (): void => {
    wake?.()
    wake = undefined
  }
  signal.addEventListener('abort', notify, { once: true })
  const checkCurrent = (): void => {
    signal.throwIfAborted()
    if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
      throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
    }
  }
  const waitFor = async (ready: () => boolean): Promise<void> => {
    while (!ready()) {
      checkCurrent()
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    }
    checkCurrent()
  }
  let subscription: Awaited<ReturnType<typeof subscribeRuntimeEnvironment>> | undefined
  const pace = openAttachmentUploadPacer(environmentId)
  const releases: ((acked: boolean) => void)[] = []
  try {
    const environment = await resolveEnvironment(userDataPath, environmentId)
    checkCurrent()
    const changed = socketProvenRevisionFailure(
      environment,
      context.expectedEnvironmentPairingRevision,
      AGENT_SESSION_ATTACHMENT_STREAM_METHOD,
      expectedEnvironmentRuntimeId
    )
    if (changed && !changed.ok) {
      throw new Error(changed.error.message)
    }
    const onClose = (): void => {
      if (!ended) {
        fail(attachmentUploadConnectionClosedMessage(translate))
      }
    }
    const stream = await subscribeRuntimeEnvironment(
      userDataPath,
      environmentId,
      AGENT_SESSION_ATTACHMENT_STREAM_METHOD,
      { uploadId },
      ATTACHMENT_STREAM_STALL_MS,
      {
        onEvent: (event) => {
          if (signal.aborted || ended) {
            return
          }
          if (event.type === 'close') {
            onClose()
            return
          }
          if (event.type === 'error') {
            fail(event.message)
            return
          }
          if (event.type !== 'response') {
            fail(attachmentUploadUnexpectedReplyMessage(translate))
            return
          }
          const { response } = event
          if (!response.ok) {
            fail(response.error.message)
            return
          }
          if (response._meta.runtimeId !== expectedEnvironmentRuntimeId) {
            fail(attachmentUploadHostRestartedMessage(translate))
            return
          }
          const reply = response.result
          if (typeof reply !== 'object' || reply === null || !('type' in reply)) {
            fail(attachmentUploadUnexpectedReplyMessage(translate))
            return
          }
          if (reply.type === 'start' && !started) {
            started = true
          } else if (
            reply.type === 'progress' &&
            started &&
            'written' in reply &&
            typeof reply.written === 'number' &&
            reply.written === Math.min(acked + ATTACHMENT_STREAM_FRAME_BYTES, size) &&
            reply.written > acked &&
            reply.written <= sent
          ) {
            acked = reply.written
            releases.shift()?.(true)
            onProgress?.(acked)
          } else if (reply.type === 'end' && started && acked === size) {
            ended = true
          } else {
            fail(attachmentUploadUnexpectedReplyMessage(translate))
            return
          }
          stall.refresh()
          notify()
        },
        onClose
      },
      () => !signal.aborted && !ended,
      signal
    )
    subscription = stream
    await waitFor(() => started)
    await writeBody(
      async (bytes) => {
        if (bytes.byteLength === 0) {
          return
        }
        const next = sent + bytes.byteLength
        await waitFor(() => next - acked <= ATTACHMENT_STREAM_WINDOW_BYTES)
        releases.push(await pace.acquire(signal))
        checkCurrent()
        sent = next
        if (!stream.sendBinary(bytes)) {
          throw new Error(attachmentUploadConnectionClosedMessage(translate))
        }
      },
      signal,
      true
    )
    await waitFor(() => ended)
  } finally {
    releases.length = 0
    pace.close()
    clearTimeout(stall)
    signal.removeEventListener('abort', notify)
    stopRetirement()
    subscription?.close()
  }
}
