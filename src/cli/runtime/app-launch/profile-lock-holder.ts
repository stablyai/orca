import { join } from 'node:path'
import { ORCAD_LOCK_FILE_NAME } from '../../../main/orcad/instance-lock/orcad-instance-lock'
import { readOrcadInstanceLockRecord } from '../../../main/orcad/instance-lock/orcad-instance-lock-record'
import { compareOrcadProcessIdentity } from '../../../main/orcad/instance-lock/orcad-process-start-time'
import { isProcessRunning } from '../connection/runtime-pid-liveness'

/** Only a proven holder counts: a crash leaves a record whose PID another program may reuse. */
export function createProfileLockHolderCheck(userDataPath: string): () => boolean {
  let holderPid: number | null = null
  return () => {
    // Proving identity runs `ps` on macOS, so a known holder is only checked for exit.
    if (!isProcessRunning(holderPid)) {
      const record = readOrcadInstanceLockRecord(join(userDataPath, ORCAD_LOCK_FILE_NAME))
      const proven = record && compareOrcadProcessIdentity(record.pid, record) === 'matches'
      holderPid = proven ? record.pid : null
    }
    return holderPid !== null
  }
}
