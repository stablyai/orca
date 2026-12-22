import type { CodexSettingsBaseline, CodexSettingsConflict } from './config-settings-baseline'

export type CodexSettingsBaselineSnapshotOptions = {
  resourceSourceHomeKey?: string
  resourceReconciliationPending?: boolean
  expectedBaseline?: string
  publishedConfig?: string
  conflicts?: ReadonlyMap<string, CodexSettingsConflict>
  mirroredRegistrations?: boolean
  mirroredMcpServers?: ReadonlySet<string>
  mirroredMcpServerRoot?: boolean
  nativeSource?: boolean
  systemHomePath?: string
  confirmNativeSource?: string
  existingBaseline?: CodexSettingsBaseline
  reconcileResources?: () => void
}
