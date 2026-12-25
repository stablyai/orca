import type { SshManagedServerStatus } from '../../../../shared/remote-runtime/ssh/ssh-types'
import { getSshHostServerStatus } from '../../../ssh/host-server/ssh-host-server-status'

type ManagedStatus = Extract<SshManagedServerStatus, { kind: 'managed' }>

const beforeSetup = new Map<string, ManagedStatus>()

/** Before "starting" or "updating" replaces a host's status, which holds its notes. */
export function rememberManagedServerNotes(targetId: string): void {
  const status = getSshHostServerStatus(targetId)
  if (status?.kind === 'managed') {
    beforeSetup.set(targetId, status)
  }
}

/** What the last move told the user, which no start or update of the server settles. */
export function takeMoveNotes(
  targetId: string,
  environmentId: string
): Pick<ManagedStatus, 'linked' | 'automationsLeftDisabled'> {
  const current = getSshHostServerStatus(targetId)
  const status = current?.kind === 'setting-up' ? beforeSetup.get(targetId) : current
  beforeSetup.delete(targetId)
  if (status?.kind !== 'managed' || status.environmentId !== environmentId) {
    return {}
  }
  const { linked, automationsLeftDisabled } = status
  return {
    ...(linked ? { linked } : {}),
    ...(automationsLeftDisabled ? { automationsLeftDisabled } : {})
  }
}
