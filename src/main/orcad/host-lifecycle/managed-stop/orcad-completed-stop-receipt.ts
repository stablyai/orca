import { lstatSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import {
  readNodeFileSyncWithinLimit,
  readNodeFileWithinLimit
} from '../../../../shared/file-content/node-bounded-file-reader'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import {
  ORCAD_STOP_RECEIPTS_DIRNAME,
  OrcadCompletedStopReceiptSchema,
  OrcadManagedStopDecisionSchema,
  OrcadManagedStopRequestSchema,
  OrcadDaemonRetirementRecordSchema,
  orcadManagedStopRequestKey,
  type OrcadCompletedStopReceipt,
  type OrcadDaemonRetirementRecord,
  type OrcadManagedStopDecision,
  type OrcadManagedStopRequest
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'

const RECEIPT_MAX_BYTES = 64 * 1024

type ReceiptKind = 'completed' | 'retirement' | 'decision'

export function orcadStopReceiptPath(request: OrcadManagedStopRequest, kind: ReceiptKind): string {
  const { transactionId, instance } = OrcadManagedStopRequestSchema.parse(request)
  const suffix = kind === 'completed' ? '' : `.${kind}`
  return join(
    dirname(instance.lockPath),
    ORCAD_STOP_RECEIPTS_DIRNAME,
    `${transactionId}${suffix}.json`
  )
}

/** Absent returns null; mismatched request receipts throw. */
export function readOrcadStopReceipt<T extends { request: OrcadManagedStopRequest }>(
  request: OrcadManagedStopRequest,
  kind: ReceiptKind,
  schema: z.ZodType<T>
): T | null {
  const path = orcadStopReceiptPath(request, kind)
  try {
    if (!lstatSync(path).isFile()) {
      throw new Error('orcad_stop_receipt_unverifiable')
    }
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
  return parseReceipt(request, schema, readNodeFileSyncWithinLimit(path, RECEIPT_MAX_BYTES).buffer)
}

export async function pollOrcadStopDecision(
  request: OrcadManagedStopRequest
): Promise<OrcadManagedStopDecision['decision'] | null> {
  const path = orcadStopReceiptPath(request, 'decision')
  try {
    if (!(await lstat(path)).isFile()) {
      throw new Error('orcad_stop_receipt_unverifiable')
    }
    const { buffer } = await readNodeFileWithinLimit(path, RECEIPT_MAX_BYTES, {
      regularFileOnly: true
    })
    return parseReceipt(request, OrcadManagedStopDecisionSchema, buffer).decision
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

function parseReceipt<T extends { request: OrcadManagedStopRequest }>(
  request: OrcadManagedStopRequest,
  schema: z.ZodType<T>,
  buffer: Buffer
): T {
  const receipt = schema.parse(JSON.parse(buffer.toString('utf8')))
  if (orcadManagedStopRequestKey(receipt.request) !== orcadManagedStopRequestKey(request)) {
    throw new Error('orcad_stop_receipt_mismatch')
  }
  return receipt
}

function writeReceipt(request: OrcadManagedStopRequest, kind: ReceiptKind, receipt: unknown): void {
  if (!writeDurableSecureJsonFile(orcadStopReceiptPath(request, kind), receipt)) {
    throw new Error('orcad_stop_receipt_permissions_unconfirmed')
  }
}

export function readOrcadCompletedStopReceipt(
  request: OrcadManagedStopRequest
): OrcadCompletedStopReceipt | null {
  return readOrcadStopReceipt(request, 'completed', OrcadCompletedStopReceiptSchema)
}

/** Persist only after proven exit and fsync even existing receipts.
 * Missing retirement records remain unverifiable. */
export function persistOrcadCompletedStopReceipt(
  request: OrcadManagedStopRequest,
  exitedAt: Date
): OrcadCompletedStopReceipt {
  const parsed = OrcadManagedStopRequestSchema.parse(request)
  const retirement = parsed.retireIdleDaemon
    ? (readOrcadDaemonRetirementRecord(parsed)?.retirement ?? 'unverifiable')
    : undefined
  const receipt = readOrcadCompletedStopReceipt(parsed) ?? {
    schemaVersion: 1 as const,
    kind: 'orcad_managed_stop_completed' as const,
    request: parsed,
    exitedAt: exitedAt.toISOString(),
    ...(retirement ? { retirement } : {})
  }
  writeReceipt(parsed, 'completed', receipt)
  return receipt
}

export function readOrcadDaemonRetirementRecord(
  request: OrcadManagedStopRequest
): OrcadDaemonRetirementRecord | null {
  return readOrcadStopReceipt(request, 'retirement', OrcadDaemonRetirementRecordSchema)
}

export function persistOrcadDaemonRetirementRecord(
  request: OrcadManagedStopRequest,
  outcome: Pick<OrcadDaemonRetirementRecord, 'retirement' | 'liveSessions' | 'reason'>
): void {
  writeReceipt(request, 'retirement', {
    schemaVersion: 1,
    kind: 'orcad_managed_stop_retirement',
    request: OrcadManagedStopRequestSchema.parse(request),
    // Name fields explicitly; extra in-process fields would fail the strict schema.
    retirement: outcome.retirement,
    liveSessions: outcome.liveSessions,
    reason: outcome.reason
  })
}
