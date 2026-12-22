import { runtimeCompatibilityChecks } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'

type RuntimeAuthority = AutomationAuthorityRef & { kind: 'runtime' }
type RuntimeIdentity = Pick<RuntimeStatus, 'runtimeId' | 'runtimeProtocolVersion'>

export function probedStatusMatchesObserved(
  authority: RuntimeAuthority,
  status: RuntimeIdentity
): boolean {
  const observed = runtimeCompatibilityChecks.get(authority.environmentId.trim())?.status
  return (
    !observed ||
    (observed.runtimeId === status.runtimeId &&
      observed.runtimeProtocolVersion === status.runtimeProtocolVersion)
  )
}

/** The cached host is still the observed one: same runtime id and protocol as its last status. */
export function confirmedHostMatchesObserved(
  authority: RuntimeAuthority,
  confirmation: Partial<RuntimeIdentity>
): boolean {
  const observed = runtimeCompatibilityChecks.get(authority.environmentId.trim())?.status
  return (
    observed !== undefined &&
    observed !== null &&
    confirmation.runtimeId !== undefined &&
    observed.runtimeId === confirmation.runtimeId &&
    observed.runtimeProtocolVersion === confirmation.runtimeProtocolVersion
  )
}
