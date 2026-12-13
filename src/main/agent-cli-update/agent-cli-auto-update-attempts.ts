import type { ReceiptHistory } from './agent-cli-receipt-history'
import {
  AgentCliAutoRunParams,
  type AutoRunRequest
} from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { writeDurableSecureJsonFile } from '../../shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

const MAX_INSTALLS = 64
const FAILURE_COOLDOWN_MS = 24 * 60 * 60_000
const writes = new Map<string, Promise<void>>()
const attemptSchema = lazyZodSchema(() =>
  z.strictObject({
    highestTargetVersion: z
      .string()
      .max(64)
      .regex(/^\d+\.\d+\.\d+$/),
    attemptedAt: z.int().nonnegative(),
    outcome: z.enum(['pending', 'succeeded', 'failed']),
    noticeShown: z.boolean()
  })
)
const keySchema = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}:(latest|stable)$/))
const ledgerSchema = lazyZodSchema(() =>
  z
    .record(keySchema, attemptSchema)
    .refine((entries) => Object.keys(entries).length <= MAX_INSTALLS)
)
type Attempt = z.infer<typeof attemptSchema>
type Install = { root?: string; program: string; channel: 'latest' | 'stable' }

export function installKey({ program, channel }: Install): string {
  // The launcher is stable when the native installer repoints it to a new version.
  return keySchema.parse(`${createHash('sha256').update(program).digest('hex')}:${channel}`)
}

function ledgerPath(root = getProfileUserDataPath()): string {
  return join(root, 'agent-cli-auto-update-attempts.json')
}

async function readLedger(file: string): Promise<Record<string, Attempt>> {
  try {
    return ledgerSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return {}
    }
    throw error
  }
}

export async function readAgentCliAutoUpdateAttempt(
  install: Install
): Promise<Attempt | undefined> {
  const file = ledgerPath(install.root)
  await writes.get(file)
  return (await readLedger(file))[installKey(install)]
}

export function canRecordAgentCliAttempt(
  previous: Attempt | undefined,
  next: Attempt,
  retryAt?: number
): boolean {
  if (retryAt !== undefined) {
    return (
      next.outcome === 'pending' &&
      previous?.outcome === 'failed' &&
      previous.attemptedAt === retryAt &&
      next.attemptedAt > retryAt &&
      previous.highestTargetVersion === next.highestTargetVersion
    )
  }
  if (next.outcome === 'pending') {
    if (!previous) {
      return true
    }
    return (
      previous.outcome !== 'pending' &&
      compareAppVersions(next.highestTargetVersion, previous.highestTargetVersion) > 0 &&
      (previous.outcome === 'succeeded' ||
        next.attemptedAt - previous.attemptedAt >= FAILURE_COOLDOWN_MS)
    )
  }
  if (
    previous?.highestTargetVersion !== next.highestTargetVersion ||
    previous.attemptedAt !== next.attemptedAt
  ) {
    return false
  }
  return (
    previous.outcome === 'pending' ||
    (previous.outcome === next.outcome && !previous.noticeShown && next.noticeShown)
  )
}

/** Only a durably recorded pending transition authorizes a new attempt. */
export function recordAgentCliAutoUpdateAttempt(
  install: Install,
  attempt: Attempt,
  retryAt?: number
): Promise<boolean> {
  const file = ledgerPath(install.root)
  const key = installKey(install)
  const next = attemptSchema.parse(attempt)
  return runKeyedSerializedOperation(writes, file, async () => {
    const ledger = await readLedger(file)
    if (!canRecordAgentCliAttempt(ledger[key], next, retryAt)) {
      return false
    }
    // Eviction would reopen another installation's retry budget.
    if (!ledger[key] && Object.keys(ledger).length >= MAX_INSTALLS) {
      return false
    }
    ledger[key] = next
    return writeDurableSecureJsonFile(file, ledger)
  })
}

export function releaseAgentCliReservation(
  install: Install,
  attempt: Attempt,
  previous: Attempt | undefined
): Promise<void> {
  const file = ledgerPath(install.root)
  const key = installKey(install)
  return runKeyedSerializedOperation(writes, file, async () => {
    const ledger = await readLedger(file)
    const current = ledger[key]
    if (
      current?.outcome !== 'pending' ||
      current.highestTargetVersion !== attempt.highestTargetVersion ||
      current.attemptedAt !== attempt.attemptedAt
    ) {
      return
    }
    if (previous) {
      ledger[key] = previous
    } else {
      delete ledger[key]
    }
    if (!(await writeDurableSecureJsonFile(file, ledger))) {
      throw new Error('Could not release CLI update reservation')
    }
  })
}

export function reconcileAgentCliAutoUpdateAttempts(history?: ReceiptHistory): Promise<void> {
  const file = ledgerPath(history?.root)
  return runKeyedSerializedOperation(writes, file, async () => {
    const ledger = await readLedger(file)
    // A synthetic failure would look retryable if a pending receipt reappeared later.
    if (!(await reconcileReceipts(ledger, history))) {
      return
    }
    const pending = Object.values(ledger).filter((entry) => entry.outcome === 'pending')
    if (!pending.length) {
      return
    }
    for (const entry of pending) {
      entry.outcome = 'failed'
    }
    if (!(await writeDurableSecureJsonFile(file, ledger))) {
      throw new Error('Could not reconcile interrupted CLI updates')
    }
  })
}

const receiptsSchema = lazyZodSchema(() =>
  z
    .array(
      AgentCliAutoRunParams.extend({
        installKey: keySchema.optional(),
        attemptedAt: z.int().nonnegative().optional(),
        retryUsed: z.boolean(),
        outcome: z.enum(['pending', 'failed', 'succeeded', 'deferred', 'interrupted', 'manual'])
      })
    )
    .max(128)
)
export type Receipt = z.infer<typeof receiptsSchema>[number]

export function checkRequest(stored: AutoRunRequest, request: AutoRunRequest) {
  const fields = ['agent', 'targetVersion', 'retryOfRequestId'] as const
  if (fields.some((key) => stored[key] !== request[key])) {
    throw new Error('CLI update requestId conflict')
  }
}

function receiptFile(root = getProfileUserDataPath()) {
  return join(root, 'agent-cli-auto-update-receipts.json')
}

async function readReceipts(file: string) {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  try {
    return receiptsSchema.parse(JSON.parse(raw))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      return null
    }
    throw error
  }
}

function settle(row: Receipt, ledger: Record<string, Attempt>): Receipt {
  const attempt = row.installKey && ledger[row.installKey]
  const exact =
    attempt &&
    attempt.attemptedAt === row.attemptedAt &&
    attempt.highestTargetVersion === row.targetVersion
  return {
    ...row,
    outcome: exact && attempt.outcome !== 'pending' ? attempt.outcome : 'interrupted'
  }
}

export async function readReceipt(id: string, recover = false, root?: string) {
  const file = receiptFile(root)
  await writes.get(file)
  const row = (await readReceipts(file))?.find((r) => r.requestId === id)
  return recover && row?.outcome === 'pending'
    ? settle(row, await readLedger(ledgerPath(root)).catch(() => ({})))
    : row
}

async function reconcileReceipts(ledger: Record<string, Attempt>, history?: ReceiptHistory) {
  const file = receiptFile(history?.root)
  const rows = await readReceipts(file).catch(() => null)
  if (!rows) {
    return false
  }
  const pending = rows.filter((r) => r.outcome === 'pending')
  for (const row of pending) {
    row.outcome = settle(row, ledger).outcome
  }
  if (pending.length && !(await writeDurableSecureJsonFile(file, rows))) {
    throw new Error('Could not reconcile CLI receipts')
  }
  await history?.recover(rows)
  return true
}

export function saveReceipt(
  row: Receipt,
  release = false,
  retryAt?: number,
  history?: ReceiptHistory,
  detail?: { previousVersion: string; failure?: 'verification' | 'install' } | 'remove'
) {
  const file = receiptFile(history?.root)
  return runKeyedSerializedOperation(writes, file, async () => {
    const rows = (await readReceipts(file)) ?? []
    const existing = rows.find((r) => r.requestId === row.requestId)
    if (!existing && detail === 'remove') {
      return row
    }
    if (existing) {
      checkRequest(existing, row)
    }
    const parent = rows.find((r) => r.requestId === row.retryOfRequestId)
    if (row.retryOfRequestId && row.outcome === 'pending') {
      if (
        !parent ||
        parent.retryUsed ||
        parent.retryOfRequestId ||
        parent.outcome !== 'failed' ||
        parent.agent !== row.agent ||
        parent.targetVersion !== row.targetVersion ||
        parent.installKey !== row.installKey ||
        retryAt === undefined ||
        parent.attemptedAt !== retryAt
      ) {
        return { ...row, outcome: 'manual' as const }
      }
      parent.retryUsed = true
    }
    if (parent && release) {
      parent.retryUsed = false
    }
    const retained = rows.filter((r) => r.requestId !== row.requestId)
    if (retained.length >= 128) {
      const pinned = rows.filter((r) => r.outcome === 'pending').map((r) => r.retryOfRequestId)
      pinned.push(row.retryOfRequestId)
      const index = retained.findIndex(
        (r) => r.outcome !== 'pending' && !pinned.includes(r.requestId)
      )
      if (index === -1) {
        throw new Error('CLI receipts full')
      }
      retained.splice(index, 1)
    }
    if (detail !== 'remove') {
      retained.push(row)
    }
    if (!(await writeDurableSecureJsonFile(file, retained))) {
      throw new Error('Could not persist CLI receipt')
    }
    await history?.publish(
      receiptsSchema.parse(retained),
      detail && detail !== 'remove' ? { requestId: row.requestId, info: detail } : undefined
    )
    return row
  })
}
