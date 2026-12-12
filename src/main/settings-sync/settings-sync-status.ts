import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import { isManagedAuthBlocked } from '../../shared/orca-profiles/orca-managed-auth-gate'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS
} from '../../shared/orca-profiles/orca-cloud-team-policy'
import type {
  SettingsSyncPendingChoice,
  SettingsSyncState,
  SettingsSyncStatus,
  SettingsSyncUpdatedBy
} from '../../shared/settings-sync/settings-sync-types'
import type { PersistedSettingsSyncState } from './settings-sync-state-store'
import { hasAnyEnabledCategory } from './settings-sync-status-and-errors'

export type CloudProbeState = {
  available: boolean
  updatedAt: number | null
  updatedBy: SettingsSyncUpdatedBy | null
}

export function isSyncAccountConnected(
  orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
): boolean {
  const auth = orcaAccount.getAuthStatus()
  return (
    auth.state === 'connected' &&
    Boolean(auth.cloud?.userId) &&
    !isManagedAuthBlocked(auth) &&
    !isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.settingsSync)
  )
}

export function buildSettingsSyncStatus(args: {
  orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
  persisted: PersistedSettingsSyncState
  runtimeState: SettingsSyncState
  errorMessage: string | null
  errorCode: string | null
  pendingFirstSyncChoice: SettingsSyncPendingChoice | null
  backupCount: number
  cloudProbe: CloudProbeState
}): SettingsSyncStatus {
  const auth = args.orcaAccount.getAuthStatus()
  const connected =
    auth.state === 'connected' && Boolean(auth.cloud?.userId) && !isManagedAuthBlocked(auth)
  const disabledByTeamPolicy =
    connected && isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.settingsSync)
  const allCategoriesOff = !hasAnyEnabledCategory(args.persisted.categories)

  let state: SettingsSyncState
  if (!connected) {
    state = 'account-required'
  } else if (disabledByTeamPolicy || args.runtimeState === 'policy-disabled') {
    state = 'policy-disabled'
  } else if (args.runtimeState === 'syncing') {
    state = 'syncing'
  } else if (args.persisted.pendingConflicts && args.persisted.enabled) {
    state = 'has-conflicts'
  } else if (args.persisted.clearedRemotelyAt !== null && !args.persisted.enabled) {
    state = 'cleared-remotely'
  } else if (args.runtimeState === 'offline') {
    state = 'offline'
  } else if (args.errorMessage) {
    state = 'error'
  } else if (!args.persisted.enabled) {
    state = 'disabled'
  } else if (allCategoriesOff) {
    state = 'paused'
  } else if (args.persisted.lastSyncedAt !== null) {
    state = 'synced'
  } else {
    state = 'idle'
  }

  return {
    accountConnected: connected,
    accountConfigured: auth.configured,
    accountEmail: auth.cloud?.email ?? null,
    disabledByTeamPolicy,
    enabled: connected && !disabledByTeamPolicy && args.persisted.enabled,
    state,
    clientId: args.persisted.clientId,
    deviceLabel: args.persisted.deviceLabel,
    categories: { ...args.persisted.categories },
    ignoredKeys: [...args.persisted.ignoredKeys],
    lastSyncedAt: args.persisted.lastSyncedAt,
    lastSyncGeneration: args.persisted.lastSyncGeneration,
    lastSyncedRevision: args.persisted.lastSyncedRevision,
    lastRemoteUpdatedAt: args.persisted.lastRemoteUpdatedAt,
    lastRemoteUpdatedBy: args.persisted.lastRemoteUpdatedBy,
    canUndoLastSync:
      args.persisted.lastBackupBeforePull !== null &&
      args.persisted.userId !== null &&
      (!connected || args.persisted.userId === auth.cloud?.userId),
    lastBackupAt: args.persisted.lastBackupBeforePull?.createdAt ?? null,
    backupCount:
      args.persisted.userId !== null && (!connected || args.persisted.userId === auth.cloud?.userId)
        ? args.backupCount
        : 0,
    errorMessage: connected ? args.errorMessage : null,
    errorCode: connected ? args.errorCode : null,
    pendingFirstSyncChoice: connected && !disabledByTeamPolicy ? args.pendingFirstSyncChoice : null,
    pendingConflicts:
      connected && !disabledByTeamPolicy && args.persisted.enabled
        ? args.persisted.pendingConflicts
        : null,
    cloudSnapshotAvailable: connected && !disabledByTeamPolicy && args.cloudProbe.available,
    cloudSnapshotUpdatedAt: connected ? args.cloudProbe.updatedAt : null,
    cloudSnapshotUpdatedBy: connected ? args.cloudProbe.updatedBy : null
  }
}
