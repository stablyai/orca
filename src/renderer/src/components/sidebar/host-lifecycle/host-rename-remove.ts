import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  clearHostSettingOverride,
  getHostSettingOverride,
  setHostSettingOverride
} from '../../../../../shared/execution-host/host-setting-overrides'
import { explicitHostMarkColor } from '../../../../../shared/execution-host/appearance/host-mark-appearance'
import { sanitizeHostMonogram } from '../../../../../shared/execution-host/appearance/host-monogram'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { HostSettingOverrides } from '../../../../../shared/execution-host/host-setting-overrides'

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

/** An invalid, neutral or blank color clears the override and returns the host to Auto. */
export function applyHostMarkColor(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId,
  nextColor: string
): OverridesMap {
  const explicit = explicitHostMarkColor(nextColor)
  return explicit
    ? setHostSettingOverride(settings, hostId, 'markColor', explicit)
    : clearHostSettingOverride(settings, hostId, 'markColor')
}

/** Blank or one character; anything else clears back to the derived monogram. */
export function applyHostMonogram(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId,
  nextMonogram: string
): OverridesMap {
  const normalized = sanitizeHostMonogram(nextMonogram)
  return normalized
    ? setHostSettingOverride(settings, hostId, 'monogram', normalized)
    : clearHostSettingOverride(settings, hostId, 'monogram')
}

/** "Reset to auto": the mark keeps its derived color and monogram. */
export function clearHostMark(
  settings: OverridesSlice | null | undefined,
  hostId: ExecutionHostId
): OverridesMap {
  const withoutColor = clearHostSettingOverride(settings, hostId, 'markColor')
  return clearHostSettingOverride({ hostSettingOverrides: withoutColor }, hostId, 'monogram')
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
