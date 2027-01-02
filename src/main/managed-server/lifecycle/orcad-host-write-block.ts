/** Why an SSH host lets Orca write nothing, for a card that names the reason instead of the host's raw error. */
import type { SshHostWriteBlock } from '#shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '#shared/errors/error-message'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { RemoteInstallOutOfSpaceError } from '../install/upload/remote-install-out-of-space'

const DISK_FULL = /no space left|quota exceeded|not enough space on the disk/iu
const NO_WRITE =
  /permission denied|not permitted|read-only file system|access to the path .+ is denied/iu
/** A file that can't be read says nothing about writing. */
const READ_REFUSED = /\bcat: [^\n]*permission denied/iu

/** A repair is tried once per SSH connection, so what stopped it holds until the next one. */
const stoppedRepairs = new WeakMap<object, { generation: number; block: SshHostWriteBlock }>()

export function hostWriteBlockOf(error: unknown): SshHostWriteBlock | null {
  if (error instanceof RemoteInstallOutOfSpaceError) {
    return 'disk-full'
  }
  if (!isSshCommandExitError(error)) {
    return null
  }
  const message = errorMessage(error)
  if (DISK_FULL.test(message)) {
    return 'disk-full'
  }
  return NO_WRITE.test(message) && !READ_REFUSED.test(message) ? 'no-write' : null
}

export function noteStoppedRepair(conn: OrcadHostTransport, error: unknown): void {
  const block = hostWriteBlockOf(error)
  if (block) {
    stoppedRepairs.set(conn, { generation: conn.getConnectGeneration(), block })
  }
}

export function stoppedRepairBlock(conn: OrcadHostTransport): SshHostWriteBlock | null {
  const stopped = stoppedRepairs.get(conn)
  return stopped?.generation === conn.getConnectGeneration() ? stopped.block : null
}

export function forgetStoppedRepair(conn: OrcadHostTransport): void {
  stoppedRepairs.delete(conn)
}
