import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsSyncPane } from './SettingsSyncPane'
import { DEFAULT_SETTINGS_SYNC_CATEGORIES } from '../../../../../shared/settings-sync/settings-sync-types'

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
        initialStatus={{
          accountConnected: false,
          accountConfigured: true,
          accountEmail: null,
          enabled: false,
          state: 'account-required',
          categories: { ...DEFAULT_SETTINGS_SYNC_CATEGORIES },
          lastSyncedAt: null,
          lastSyncedRevision: 0,
          lastRemoteUpdatedAt: null,
          lastRemoteUpdatedBy: null,
          canUndoLastSync: false,
          lastBackupAt: null,
          errorMessage: null,
          errorCode: null,
          pendingFirstSyncChoice: null
        }}
      />
    </div>
  )
})

export const synced = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'local-default',
      configured: true,
      state: 'connected',
      persistence: 'encrypted',
      cloud: {
        cloudProfileId: 'cp_demo',
        userId: 'usr_demo',
        email: 'alex@example.com',
        displayName: 'Alex Chen',
        linkedAt: 1733900000000
      }
    }
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={{
          accountConnected: true,
          accountConfigured: true,
          accountEmail: 'alex@example.com',
          enabled: true,
          state: 'synced',
          categories: { ...DEFAULT_SETTINGS_SYNC_CATEGORIES },
          lastSyncedAt: 1733950000000,
          lastSyncedRevision: 7,
          lastRemoteUpdatedAt: 1733949900000,
          lastRemoteUpdatedBy: { machineLabel: null, platform: 'darwin' },
          canUndoLastSync: true,
          lastBackupAt: 1733949800000,
          errorMessage: null,
          errorCode: null,
          pendingFirstSyncChoice: null
        }}
      />
    </div>
  )
})

export const firstSyncConflict = defineFixture({
  width: 720,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'local-default',
      configured: true,
      state: 'connected',
      persistence: 'encrypted',
      cloud: {
        cloudProfileId: 'cp_demo',
        userId: 'usr_demo',
        email: 'alex@example.com',
        displayName: 'Alex Chen',
        linkedAt: 1733900000000
      }
    }
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <SettingsSyncPane
        initialStatus={{
          accountConnected: true,
          accountConfigured: true,
          accountEmail: 'alex@example.com',
          enabled: false,
          state: 'disabled',
          categories: { ...DEFAULT_SETTINGS_SYNC_CATEGORIES },
          lastSyncedAt: null,
          lastSyncedRevision: 0,
          lastRemoteUpdatedAt: 1733949900000,
          lastRemoteUpdatedBy: { machineLabel: null, platform: 'darwin' },
          canUndoLastSync: false,
          lastBackupAt: null,
          errorMessage: null,
          errorCode: null,
          pendingFirstSyncChoice: {
            remoteRevision: 4,
            diff: {
              totalDifferences: 9,
              byCategory: {
                appearance: 2,
                terminal: 4,
                editor: 1,
                agents: 0,
                workflows: 1,
                keybindings: 1
              },
              sampleKeys: ['settings.theme', 'settings.terminalFontSize'],
              remoteUpdatedAt: 1733949900000,
              remoteUpdatedBy: { machineLabel: null, platform: 'darwin' }
            }
          }
        }}
      />
    </div>
  )
})
