import {
  PIPELINE_EVENT_STREAM_METHODS as methods,
  PIPELINE_EVENT_STREAM_VERSION as schemaVersion,
  PipelineEventAck,
  PipelineEventError,
  PipelineEventStreamFrame,
  type PipelineEventCliFrame,
  type PipelineEventSubscribe
} from '../../shared/pipelines/v2/pipeline-event-stream-contract'
import {
  samePipelineEventCursor,
  samePipelineEventScope
} from '../../shared/pipelines/v2/pipeline-event-cursor'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type WritePipelineEventFrame = (frame: PipelineEventCliFrame) => Promise<void>

export async function followPipelineEvents(
  client: Pick<RuntimeClient, 'call' | 'followPipelineEvents'>,
  input: PipelineEventSubscribe,
  write: WritePipelineEventFrame,
  untilTerminal: boolean,
  snapshotRevision?: number
): Promise<number> {
  const controller = new AbortController()
  let applied = input.cursor
  let revision = snapshotRevision
  let subscriptionId: string | undefined
  let exitCode: number | undefined
  let streamEnded = false
  let protocolFailed = false
  let queued = 0
  let output = Promise.resolve()
  let failure: unknown
  const watchdog = setTimeout(() => controller.abort(), 3000)

  const apply = async (frame: PipelineEventStreamFrame): Promise<void> => {
    if (exitCode !== undefined || protocolFailed) {
      return
    }
    if (frame.type === 'error' || frame.type === 'events_lost') {
      if (
        frame.type === 'events_lost' &&
        !samePipelineEventCursor(applied, frame.deliveredCursor)
      ) {
        throw invalidStream()
      }
      await write(frame)
      exitCode = 1
      controller.abort()
      return
    }
    if (frame.type === 'subscribed') {
      if (
        subscriptionId ||
        !samePipelineEventCursor(input.cursor, frame.acceptedCursor) ||
        !samePipelineEventScope(input.cursor.scope, frame.watermark.scope) ||
        frame.watermark.sequence < input.cursor.sequence
      ) {
        throw invalidStream()
      }
      subscriptionId = frame.subscriptionId
      await write(frame)
      return
    }
    if (!subscriptionId) {
      throw invalidStream()
    }
    if (frame.type === 'heartbeat') {
      if (!samePipelineEventCursor(applied, frame.deliveredCursor)) {
        throw invalidStream()
      }
      await write(frame)
      return
    }
    if (!samePipelineEventScope(applied.scope, frame.cursor.scope)) {
      throw invalidStream()
    }
    if (frame.cursor.sequence <= applied.sequence) {
      return
    }
    if (
      frame.cursor.sequence !== applied.sequence + 1 ||
      (revision !== undefined && frame.run.revision < revision)
    ) {
      throw invalidStream()
    }
    await write(frame)
    applied = frame.cursor
    revision = frame.run.revision
    if (!streamEnded && !controller.signal.aborted) {
      const ack = { schemaVersion, type: 'ack', subscriptionId, appliedCursor: applied } as const
      const response = await client.call<unknown>(methods.ack, ack, { timeoutMs: 1000 })
      const confirmed = PipelineEventAck.safeParse(response.result)
      if (
        confirmed.success &&
        samePipelineEventCursor(confirmed.data.appliedCursor, applied) &&
        confirmed.data.subscriptionId === subscriptionId
      ) {
        await write(confirmed.data)
      } else if (!streamEnded) {
        const refusal = PipelineEventError.safeParse(response.result)
        if (refusal.success) {
          throw new RuntimeClientError(refusal.data.code, refusal.data.code)
        }
        throw invalidStream()
      }
    }
    if (untilTerminal && frame.type === 'terminal') {
      exitCode = 0
      controller.abort()
    }
  }

  try {
    await client.followPipelineEvents(input, {
      signal: controller.signal,
      onFrame: (value) => {
        if (controller.signal.aborted || streamEnded) {
          return
        }
        const frame = PipelineEventStreamFrame.safeParse(value)
        if (!frame.success || queued >= 32) {
          failure = invalidStream()
          protocolFailed = true
          controller.abort()
          return
        }
        watchdog.refresh()
        streamEnded = frame.data.type === 'error' || frame.data.type === 'events_lost'
        queued++
        output = output
          .then(() => apply(frame.data))
          .catch((error: unknown) => {
            failure = error
            protocolFailed = true
            controller.abort()
          })
          .finally(() => {
            queued--
          })
      }
    })
  } catch (error) {
    failure ??= error
  } finally {
    clearTimeout(watchdog)
    controller.abort()
  }
  await output
  if (exitCode === undefined) {
    await write(pipelineEventCliFailure(failure, applied))
  }
  return exitCode ?? 1
}

export function pipelineEventCliFailure(
  error: unknown,
  appliedCursor?: PipelineEventSubscribe['cursor']
): PipelineEventCliFrame {
  const code = error instanceof RuntimeClientError ? error.code : ''
  if (
    error === undefined ||
    (error instanceof DOMException && error.name === 'AbortError') ||
    code === 'runtime_timeout' ||
    code === 'runtime_unavailable' ||
    code === 'remote_runtime_unavailable'
  ) {
    return { schemaVersion, type: 'transport_status', status: 'disconnected', appliedCursor }
  }
  if (code === 'unauthorized' || code === 'forbidden' || code === 'runtime_access_denied') {
    return { schemaVersion, type: 'error', code: 'permission_denied' }
  }
  if (code === 'runtime_source_mismatch' || code === 'runtime_source_unverifiable') {
    return { schemaVersion, type: 'error', code: 'pipeline_runtime_identity_changed' }
  }
  if (
    code === 'method_not_found' ||
    code === 'method_not_supported' ||
    code === 'incompatible_runtime'
  ) {
    return { schemaVersion, type: 'error', code: 'capability_unavailable' }
  }
  const parsed = PipelineEventError.shape.code.safeParse(code)
  return {
    schemaVersion,
    type: 'error',
    code: parsed.success ? parsed.data : 'pipeline_stream_unavailable'
  }
}

function invalidStream() {
  return new RuntimeClientError(
    'pipeline_stream_unavailable',
    'The runtime returned inconsistent pipeline events.'
  )
}
