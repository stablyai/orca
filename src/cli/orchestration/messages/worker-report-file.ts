import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import { WORKER_REPORT_FILES_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRequestSelection } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WorkerReportFile } from '../../../shared/orchestration/workers/worker-report-file'
import type { RetryAfterOutage } from '../recovery/mutation-request'
import { readRetryRequestFlag } from '../recovery/retry-request-flag'

export type WorkerReportReplay =
  | { state: 'completed'; contentBase64?: string }
  | { state: 'pending' }

export async function readWorkerReport(
  client: RuntimeClient,
  messageId: string,
  scope: { terminal?: string; run?: string } = {}
) {
  const result = await client.call<{ reportFile?: WorkerReportFile }>('orchestration.inbox', {
    report: messageId,
    ...scope
  })
  if (result.result.reportFile?.messageId !== messageId) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the mailbox host to read a captured report by message ID.'
    )
  }
  const file = result.result.reportFile
  if (
    createHash('sha256').update(Buffer.from(file.contentBase64, 'base64')).digest('hex') !==
    file.sha256
  ) {
    throw new RuntimeClientError(
      'invalid_report',
      'The stored report bytes do not match their SHA-256 digest.'
    )
  }
  return { ...result, result: file }
}

const SendReceipt = z.union([
  z.object({ message: z.object({ id: z.string(), payload: z.string().nullable() }) }),
  z.object({ relay: z.object({ reportContentBase64: z.string().optional() }) })
])

async function retryReportRead<T>(
  read: () => Promise<T>,
  retryAfterOutage?: RetryAfterOutage
): Promise<T> {
  for (;;) {
    try {
      return await read()
    } catch (error) {
      if (!(await retryAfterOutage?.(error))) {
        throw error
      }
    }
  }
}

/** Rebuild the original keyed request from its receipt, even if the worker folder is gone. */
export async function reportReplay(
  client: RuntimeClient,
  flags: Map<string, string | boolean>,
  retryAfterOutage?: RetryAfterOutage
): Promise<WorkerReportReplay | undefined> {
  const request = readRetryRequestFlag(flags)
  if (!request) {
    return undefined
  }
  const shown = await retryReportRead(
    () =>
      client.call<{ state: string; receipt?: unknown }>('orchestration.requestShow', { request }),
    retryAfterOutage
  )
  if (shown.result.state === 'absent') {
    if (flags.has('retry-unsent-report')) {
      return undefined
    }
    throw new RuntimeClientError(
      'retry_not_replayable',
      'This report has no retained receipt. Inspect the Dispatch and its inbox. If a new report is still needed, submit it without --retry-request.'
    )
  }
  if (shown.result.state === 'pending') {
    return { state: 'pending' }
  }
  if (shown.result.state !== 'completed') {
    throw new RuntimeClientError(
      'invalid_runtime_response',
      'Unrecognized worker report receipt state.'
    )
  }
  const receipt = SendReceipt.safeParse(shown.result.receipt)
  if (!receipt.success) {
    throw new RuntimeClientError('request_mismatch', 'This request did not record a worker report.')
  }
  const sent = receipt.data
  if ('relay' in sent) {
    return { state: 'completed', contentBase64: sent.relay.reportContentBase64 }
  }
  const payload = z
    .object({ reportSha256: z.string().optional() })
    .parse(JSON.parse(sent.message.payload ?? '{}'))
  // Replay a receipt from before file capture with its original path-only payload.
  if (!payload.reportSha256) {
    return { state: 'completed' }
  }
  const file = await retryReportRead(
    () => readWorkerReport(client, sent.message.id),
    retryAfterOutage
  )
  return { state: 'completed', contentBase64: file.result.contentBase64 }
}

export function workerReportCallOptions(
  params: unknown,
  replay: WorkerReportReplay | undefined,
  options?: RuntimeCallOptions
): RuntimeCallOptions {
  const reportOptions: RuntimeCallOptions = { ...options }
  if (replay) {
    reportOptions.orchestrationReplayOnly = true
  }
  if (replay?.state !== 'completed' || replay.contentBase64 !== undefined) {
    reportOptions.requestSelection = reportFileRecipient(params, options?.requestSelection)
  }
  return reportOptions
}

function reportFileRecipient(
  params: unknown,
  selection?: RuntimeRequestSelection
): RuntimeRequestSelection {
  return {
    ...selection,
    paramsForStatus(status) {
      const host = z.object({ capabilities: z.array(z.string()) }).safeParse(status)
      if (!host.success || !host.data.capabilities.includes(WORKER_REPORT_FILES_CAPABILITY)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update the worker runtime to capture --report-path. Nothing was sent.',
          { requestSent: false, effectsApplied: false }
        )
      }
      return selection ? selection.paramsForStatus(status) : params
    }
  }
}
