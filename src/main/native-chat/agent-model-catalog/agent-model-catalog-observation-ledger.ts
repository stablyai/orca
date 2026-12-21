import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import {
  acquireOrcadInstanceLock,
  type OrcadInstanceLockHooks
} from '../../orcad/instance-lock/orcad-instance-lock'
import type { OrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import type { AgentModelCatalogObservationLedger } from './agent-model-catalog-observation-sequence'

const LEDGER_FILE = 'agent-model-catalog-observation-seq.json'
// Its own lock, shared by the desktop backend and orcad: their instance locks guard different roots.
const OWNER_DIRECTORY = 'agent-model-catalog-observation-owner'

/** The reservation recorded on disk: 0 when none exists yet, null when it cannot be trusted. */
function readReserved(path: string): number | null {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : null
  }
  try {
    const reserved = (JSON.parse(text) as { reserved?: unknown }).reserved
    return typeof reserved === 'number' && Number.isSafeInteger(reserved) && reserved >= 0
      ? reserved
      : null
  } catch {
    return null
  }
}

function writeDurably(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`
  const fd = openSync(temporary, 'w')
  try {
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temporary, path)
}

/**
 * Kept apart from the catalog database, whose schema changes rebuild it: losing the reservation
 * would let a later run issue sequences a consumer has already seen. An unreadable or invalid file
 * stops issuing (it is never overwritten from a guess), so consumers fail closed.
 */
export function createAgentModelCatalogObservationLedger(
  directory: string,
  lockHooks: OrcadInstanceLockHooks = {}
): AgentModelCatalogObservationLedger & { close: () => void } {
  const path = join(directory, LEDGER_FILE)
  let lost = false
  let lock: OrcadInstanceLock | null = null
  // Taken before the ledger is read and held for the process: a live holder elsewhere means this
  // process never issues. A crashed holder's lock is reclaimed by the lock's own dead-holder check.
  try {
    lock = acquireOrcadInstanceLock(join(directory, OWNER_DIRECTORY), {
      enforcePrivateDataRoot: false,
      ...lockHooks,
      onExclusivityLost: () => {
        lost = true
        lockHooks.onExclusivityLost?.()
      }
    })
  } catch {
    lock = null
  }
  const owns = (): boolean => lock !== null && !lost
  return {
    owns,
    reserved: () => (owns() ? readReserved(path) : null),
    reserve(from, size) {
      const reserved = owns() ? readReserved(path) : null
      if (reserved === null) {
        return null
      }
      const start = Math.max(from, reserved + 1)
      const limit = start + size - 1
      if (!Number.isSafeInteger(limit)) {
        return null
      }
      try {
        writeDurably(path, JSON.stringify({ reserved: limit }))
      } catch {
        return null
      }
      return { start, limit }
    },
    close() {
      lock?.release()
      lock = null
    }
  }
}
