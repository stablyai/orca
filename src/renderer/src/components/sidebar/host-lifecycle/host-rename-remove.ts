import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  clearHostSettingOverride,
  getHostSettingOverride,
  setHostSettingOverride
} from '../../../../../shared/execution-host/host-setting-overrides'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { HostSettingOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import type { HostSidebarAppearance } from '../../../../../shared/execution-host/appearance/host-sidebar-appearance'

type OverridesSlice = Pick<GlobalSettings, 'hostSettingOverrides'>
type OverridesMap = Partial<Record<ExecutionHostId, HostSettingOverrides>>

/** Undefined means the host uses its derived label. */
export function getHostDisplayLabelOverride(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId
): string | undefined {
  return getHostSettingOverride(settings, hostId, 'displayLabel')
}

/** A blank rename clears the override and restores the derived label. */
export function applyHostRename(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId,
  nextLabel: string
): OverridesMap {
  return setHostSettingOverride(settings, hostId, 'displayLabel', nextLabel)
}

export function clearHostRename(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId
): OverridesMap {
  return clearHostSettingOverride(settings, hostId, 'displayLabel')
}

export function applyHostAppearance(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId,
  displayLabel: string,
  appearance: HostSidebarAppearance
): OverridesMap {
  const withLabel = setHostSettingOverride(settings, hostId, 'displayLabel', displayLabel)
  const withIcon = setHostSettingOverride(
    { hostSettingOverrides: withLabel },
    hostId,
    'sidebarIcon',
    appearance.icon
  )
  return setHostSettingOverride(
    { hostSettingOverrides: withIcon },
    hostId,
    'sidebarDisplayMode',
    appearance.displayMode
  )
}

export function clearHostAppearance(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId
): OverridesMap {
  const withoutLabel = clearHostSettingOverride(settings, hostId, 'displayLabel')
  const withoutIcon = clearHostSettingOverride(
    { hostSettingOverrides: withoutLabel },
    hostId,
    'sidebarIcon'
  )
  return clearHostSettingOverride(
    { hostSettingOverrides: withoutIcon },
    hostId,
    'sidebarDisplayMode'
  )
}

export type HostRemovalTarget =
  | { kind: 'ssh'; targetId: string }
  | { kind: 'runtime'; environmentId: string }
  | null

/** Runtime removal needs server-pane context; SSH targets can be removed inline. */
export function resolveHostRemoval(hostId: ExecutionHostId): HostRemovalTarget {
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'ssh') {
    return { kind: 'ssh', targetId: parsed.targetId }
  }
  if (parsed?.kind === 'runtime') {
    return { kind: 'runtime', environmentId: parsed.environmentId }
  }
  return null
}
