import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { MAX_ORCAD_LOCK_BYTES } from './orcad-instance-lock-reclaim'
import { parseOrcadInstanceLockRecord, type OrcadLockRecord } from './orcad-instance-lock-record'

const refreshing = new WeakSet<OrcadLockRecord>()

export function refreshOrcadLockTimestamp(path: string, owner: OrcadLockRecord): void {
  if (refreshing.has(owner)) {
    return
  }
  refreshing.add(owner)
  void touchOwnedLock(path, owner)
    .catch((error: unknown) =>
      console.warn('[orcad] could not refresh the instance lock heartbeat:', error)
    )
    .finally(() => refreshing.delete(owner))
}

async function touchOwnedLock(path: string, owner: OrcadLockRecord): Promise<void> {
  // Windows requires write access to set timestamps through a handle.
  const flags =
    process.platform === 'win32' ? constants.O_RDWR : constants.O_RDONLY | constants.O_NONBLOCK
  const file = await open(path, flags)
  try {
    // Release or takeover can replace the path while open or utimes is pending.
    const { buffer } = await readNodeFileHandleWithinLimit(file, MAX_ORCAD_LOCK_BYTES, {
      regularFileOnly: true
    })
    if (parseOrcadInstanceLockRecord(buffer.toString('utf8'))?.nonce === owner.nonce) {
      const now = new Date()
      await file.utimes(now, now)
    }
  } finally {
    await file.close()
  }
}
