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
type Install = { program: string; channel: 'latest' | 'stable' }

function installKey({ program, channel }: Install): string {
  // The launcher is stable when the native installer repoints it to a new version.
  return keySchema.parse(`${createHash('sha256').update(program).digest('hex')}:${channel}`)
}

function ledgerPath(): string {
  return join(getProfileUserDataPath(), 'agent-cli-auto-update-attempts.json')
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
  const file = ledgerPath()
  await writes.get(file)
  return (await readLedger(file))[installKey(install)]
}

export function canRecordAgentCliAttempt(previous: Attempt | undefined, next: Attempt): boolean {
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
  attempt: Attempt
): Promise<boolean> {
  const file = ledgerPath()
  const key = installKey(install)
  const next = attemptSchema.parse(attempt)
  return runKeyedSerializedOperation(writes, file, async () => {
    const ledger = await readLedger(file)
    if (!canRecordAgentCliAttempt(ledger[key], next)) {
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
  const file = ledgerPath()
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

export function reconcileAgentCliAutoUpdateAttempts(): Promise<void> {
  const file = ledgerPath()
  return runKeyedSerializedOperation(writes, file, async () => {
    const ledger = await readLedger(file)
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
