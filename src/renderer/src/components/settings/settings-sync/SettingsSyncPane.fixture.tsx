import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsSyncPane } from './SettingsSyncPane'
import {
  DEFAULT_SETTINGS_SYNC_CATEGORIES,
  type SettingsSyncStatus
} from '../../../../../shared/settings-sync/settings-sync-types'

const BASE_CONNECTED_STORE = {
  orcaProfileAuthStatus: {
    activeProfileId: 'local-default',
    configured: true,
    state: 'connected' as const,
    persistence: 'encrypted' as const,
    cloud: {
      cloudProfileId: 'cp_demo',
      userId: 'usr_demo',
      email: 'alex@example.com',
      displayName: 'Alex Chen',
      linkedAt: 1733900000000
    }
  }
}

function makeStatus(overrides: Partial<SettingsSyncStatus>): SettingsSyncStatus {
  return {
    accountConnected: true,
    accountConfigured: true,
    accountEmail: 'alex@example.com',
    disabledByTeamPolicy: false,
    enabled: false,
    state: 'disabled',
    clientId: 'client-demo-1',
    deviceLabel: null,
    categories: { ...DEFAULT_SETTINGS_SYNC_CATEGORIES },
    ignoredKeys: [],
    lastSyncedAt: null,
    lastSyncGeneration: 0,
    lastSyncedRevision: 0,
    lastRemoteUpdatedAt: null,
    lastRemoteUpdatedBy: null,
    canUndoLastSync: false,
    lastBackupAt: null,
    backupCount: 0,
    errorMessage: null,
    errorCode: null,
    pendingFirstSyncChoice: null,
    pendingConflicts: null,
    cloudSnapshotAvailable: false,
    cloudSnapshotUpdatedAt: null,
    cloudSnapshotUpdatedBy: null,
    ...overrides
  }
}

export const signedOut = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'local-default',
      configured: true,
      state: 'local',
      persistence: 'encrypted'
    }
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={makeStatus({
          accountConnected: false,
          accountEmail: null,
          state: 'account-required'
        })}
      />
    </div>
  )
})

export const signedOutExpanded = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'local-default',
      configured: true,
      state: 'local',
      persistence: 'encrypted'
    }
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        defaultOptionsOpen
        initialStatus={makeStatus({
          accountConnected: false,
          accountEmail: null,
          state: 'account-required'
        })}
      />
    </div>
  )
})

export const readyCloudFound = defineFixture({
  width: 720,
  store: BASE_CONNECTED_STORE,
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={makeStatus({
          enabled: false,
          state: 'disabled',
          cloudSnapshotAvailable: true,
          cloudSnapshotUpdatedAt: 1733949900000,
          cloudSnapshotUpdatedBy: {
            clientId: 'client-other-2',
            machineLabel: 'Work Mac',
            platform: 'darwin'
          }
        })}
      />
    </div>
  )
})

export const synced = defineFixture({
  width: 720,
  store: BASE_CONNECTED_STORE,
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={makeStatus({
          enabled: true,
          state: 'synced',
          deviceLabel: 'Work Mac',
          ignoredKeys: ['settings.terminalFontSize'],
          lastSyncedAt: 1733950000000,
          lastSyncGeneration: 1,
          lastSyncedRevision: 7,
          lastRemoteUpdatedAt: 1733949900000,
          lastRemoteUpdatedBy: {
            clientId: 'client-demo-1',
            machineLabel: 'Work Mac',
            platform: 'darwin'
          },
          canUndoLastSync: true,
          lastBackupAt: 1733949800000,
          backupCount: 4
        })}
      />
    </div>
  )
})

export const syncedExpanded = defineFixture({
  width: 720,
  store: BASE_CONNECTED_STORE,
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        defaultOptionsOpen
        initialStatus={makeStatus({
          enabled: true,
          state: 'synced',
          deviceLabel: 'Work Mac',
          ignoredKeys: ['settings.terminalFontSize'],
          lastSyncedAt: 1733950000000,
          lastSyncGeneration: 1,
          lastSyncedRevision: 7,
          lastRemoteUpdatedAt: 1733949900000,
          lastRemoteUpdatedBy: {
            clientId: 'client-demo-1',
            machineLabel: 'Work Mac',
            platform: 'darwin'
          },
          canUndoLastSync: true,
          lastBackupAt: 1733949800000,
          backupCount: 4
        })}
      />
    </div>
  )
})

export const hasConflicts = defineFixture({
  width: 720,
  store: BASE_CONNECTED_STORE,
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={makeStatus({
          enabled: true,
          state: 'has-conflicts',
          lastSyncedAt: 1733950000000,
          lastSyncGeneration: 1,
          lastSyncedRevision: 7,
          lastRemoteUpdatedAt: 1733950100000,
          lastRemoteUpdatedBy: {
            clientId: 'client-other-2',
            machineLabel: 'Linux Dev',
            platform: 'linux'
          },
          backupCount: 5,
          pendingConflicts: {
            detectedAt: 1733950200000,
            remoteSyncGeneration: 1,
            remoteRevision: 8,
            localFingerprint: 'fp-1',
            items: [
              {
                id: 'settings.theme',
                path: { section: 'settings', key: 'theme' },
                category: 'appearance',
                label: 'Color theme',
                localValue: 'dark',
                remoteValue: 'light',
                baseValue: 'system'
              },
              {
                id: 'settings.terminalFontSize',
                path: { section: 'settings', key: 'terminalFontSize' },
                category: 'terminal',
                label: 'Terminal font size',
                localValue: 15,
                remoteValue: 13,
                baseValue: 14
              }
            ]
          }
        })}
      />
    </div>
  )
})

export const firstSyncConflict = defineFixture({
  width: 720,
  store: BASE_CONNECTED_STORE,
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={makeStatus({
          lastRemoteUpdatedAt: 1733949900000,
          lastRemoteUpdatedBy: { machineLabel: 'Work Mac', platform: 'darwin' },
          pendingFirstSyncChoice: {
            remoteSyncGeneration: 1,
            remoteRevision: 4,
            localFingerprint: 'fp-first',
            isLocalPristine: false,
            diff: {
              totalDifferences: 3,
              byCategory: {
                appearance: 1,
                terminal: 1,
                editor: 0,
                agents: 0,
                workflows: 0,
                keybindings: 1
              },
              sampleKeys: ['settings.theme', 'settings.terminalFontSize'],
              thisOsKeybindingDiffs: 1,
              otherOsKeybindingDiffs: 0,
              items: [
                {
                  id: 'settings.theme',
                  path: { section: 'settings', key: 'theme' },
                  category: 'appearance',
                  label: 'Color theme',
                  localValue: 'dark',
                  remoteValue: 'light',
                  kind: 'conflict'
                },
                {
                  id: 'settings.terminalFontSize',
                  path: { section: 'settings', key: 'terminalFontSize' },
                  category: 'terminal',
                  label: 'Terminal font size',
                  localValue: 14,
                  remoteValue: 16,
                  kind: 'conflict'
                },
                {
                  id: 'keybindings.mac:app.settings',
                  path: { section: 'keybindings', bucket: 'mac', actionId: 'app.settings' },
                  category: 'keybindings',
                  label: 'Shortcut: app.settings (macOS)',
                  localValue: undefined,
                  remoteValue: ['Cmd+,'],
                  kind: 'remote-only'
                }
              ],
              remoteUpdatedAt: 1733949900000,
              remoteUpdatedBy: { machineLabel: 'Work Mac', platform: 'darwin' }
            }
          }
        })}
      />
    </div>
  )
})
