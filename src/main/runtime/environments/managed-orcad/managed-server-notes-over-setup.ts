import type { SshManagedServerStatus } from '#shared/remote-runtime/ssh/ssh-types'
import { getSshHostServerStatus } from '../../../ssh/host-server/ssh-host-server-status'

type ManagedStatus = Extract<SshManagedServerStatus, { kind: 'managed' }>

const beforeSetup = new Map<string, ManagedStatus>()

const isStatusOf = (
  status: SshManagedServerStatus | null | undefined,
  environmentId: string
): status is ManagedStatus => status?.kind === 'managed' && status.environmentId === environmentId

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
  if (!isStatusOf(status, environmentId)) {
    return {}
  }
  const { linked, automationsLeftDisabled } = status
  return {
    ...(linked ? { linked } : {}),
    ...(automationsLeftDisabled ? { automationsLeftDisabled } : {})
  }
}

/** The status to publish once a server refused automations; null while its setup or another server has the row. */
export function noteAutomationsLeftDisabled(
  targetId: string,
  environmentId: string,
  refused: readonly string[]
): ManagedStatus | null {
  const current = getSshHostServerStatus(targetId)
  const isSettingUp = current?.kind === 'setting-up'
  const status = isSettingUp ? beforeSetup.get(targetId) : current
  if (!isSettingUp && status && !isStatusOf(status, environmentId)) {
    return null
  }
  const noted: ManagedStatus = isStatusOf(status, environmentId)
    ? status
    : { kind: 'managed', environmentId }
  const next = {
    ...noted,
    automationsLeftDisabled: [...new Set([...(noted.automationsLeftDisabled ?? []), ...refused])]
  }
  if (isSettingUp) {
    beforeSetup.set(targetId, next)
    return null
  }
  return next
}

export function removeAutomationLeftDisabled(
  targetId: string,
  environmentId: string,
  automationId: string
): ManagedStatus | null {
  const current = getSshHostServerStatus(targetId)
  const isSettingUp = current?.kind === 'setting-up'
  const status = isSettingUp ? beforeSetup.get(targetId) : current
  if (!isStatusOf(status, environmentId)) {
    return null
  }
  const { automationsLeftDisabled = [], ...rest } = status
  const left = automationsLeftDisabled.filter((id) => id !== automationId)
  if (left.length === automationsLeftDisabled.length) {
    return null
  }
  const next = { ...rest, ...(left.length > 0 ? { automationsLeftDisabled: left } : {}) }
  if (isSettingUp) {
    beforeSetup.set(targetId, next)
    return null
  }
  return next
}
