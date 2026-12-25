import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** Sentinel scope for "edit the shared client default" rather than a host override. */
export const CLIENT_DEFAULT_SCOPE = 'client-default'

export type HostSettingScope = typeof CLIENT_DEFAULT_SCOPE | ExecutionHostId

export function isHostScope(scope: HostSettingScope): scope is ExecutionHostId {
  return scope !== CLIENT_DEFAULT_SCOPE
}
