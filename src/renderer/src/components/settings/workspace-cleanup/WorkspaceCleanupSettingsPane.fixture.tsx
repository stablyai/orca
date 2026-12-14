import type { WorkspaceCleanupProfileStorageStatus } from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { getDefaultWorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupReport } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { useAppStore } from '@/store'
import { SettingsSection } from '../section-layout/SettingsSection'
import { WorkspaceCleanupSettingsPane } from './WorkspaceCleanupSettingsPane'

const settings = {
  ...getDefaultSettings('/Users/test'),
  uiLanguage: 'en' as const,
  workspaceCleanupPolicy: { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
}

const startedAt = Date.parse('2026-11-16T09:00:00.000Z')

const report: WorkspaceCleanupReport = {
  running: false,
  nextRunAt: startedAt + 60 * 60 * 1000,
  runs: [
    {
      id: 'run-1',
      trigger: 'hourly',
      startedAt,
      finishedAt: startedAt + 4_000,
      counts: { removed: 1, archived: 0, kept: 0, failed: 0 },
      freedBytes: 412_000_000,
      chatHistory: { deleted: 38, failed: 0, freedBytes: 214_000_000 },
      rows: [
        {
          worktreeId: 'app::/Users/test/orca/workspaces/app/login-form',
          repoId: 'app',
          repoName: 'app',
          displayName: 'login-form',
          branch: 'login-form',
          path: '/Users/test/orca/workspaces/app/login-form',
          outcome: 'removed',
          reason: 'merged',
          prNumber: 412,
          sizeBytes: 412_000_000
        }
      ]
    }
  ]
}

const storageStatus: WorkspaceCleanupProfileStorageStatus = {
  stateDirectory: '/sample/orca-profile',
  running: false,
  scanId: null,
  startedAt: null,
  finishedAt: null,
  result: null,
  error: null,
  volume: {
    availableBytes: 43_000_000_000,
    freeBytes: 32_000_000_000,
    totalBytes: 995_000_000_000,
    sampledAt: startedAt
  }
}

function setup(): void {
  Object.assign(window.api, {
    runtime: {
      ...window.api.runtime,
      call: async ({ method }: { method: string }) => ({
        id: 'fixture',
        ok: true,
        result:
          method === 'workspaceCleanup.profileStorage.status'
            ? measuredStorageStatus()
            : method === 'workspaceCleanup.report'
              ? report
              : { evaluatedAt: 0, rows: [] }
      })
    }
  })
}

function Pane(): React.JSX.Element {
  const current = useAppStore((state) => state.settings)
  return (
    <div className="settings-view-shell px-4">
      <SettingsSection
        id="workspace-cleanup"
        title="Workspace Cleanup"
        description="Remove workspaces you're done with. Before removing anything, Orca checks again for unsaved work."
        forceVisible
      >
        <WorkspaceCleanupSettingsPane
          hostScope={{ target: { kind: 'local' }, available: true }}
          settings={current}
          updateSettings={(updates) =>
            useAppStore.setState((state) => ({ settings: { ...state.settings!, ...updates } }))
          }
        />
      </SettingsSection>
    </div>
  )
}

export const withActivity = defineFixture({
  width: 760,
  store: { settings },
  setup,
  render: () => <Pane />
})
async function settle(): Promise<void> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

function ProofPane(): React.JSX.Element {
  return (
    <div className="h-[840px] space-y-6 overflow-y-auto scrollbar-sleek">
      <Pane />
    </div>
  )
}

async function english(): Promise<void> {
  await setRendererUiLanguage('en')
  await settle()
}

function measuredStorageStatus(): WorkspaceCleanupProfileStorageStatus {
  const measuredAt = Date.now() - 15 * 60_000
  const entries = [
    { name: 'chat-temporary', gib: 76 },
    { name: 'chat-scratch', gib: 67 },
    { name: 'codex-accounts', gib: 1.8 },
    { name: 'claude-accounts', gib: 0.6 },
    { name: 'Cache', gib: 1.5 },
    { name: 'agent-session-attachments', gib: 0.4 }
  ].map(({ name, gib }) => ({
    name,
    referencedBytes: Math.round(gib * 1024 ** 3),
    uniqueAllocatedBytes: Math.round(gib * 1024 ** 3),
    skippedEntries: 0
  }))
  const bytes = entries.reduce((sum, entry) => sum + entry.uniqueAllocatedBytes, 0)
  return {
    ...storageStatus,
    startedAt: measuredAt - 10_000,
    finishedAt: measuredAt,
    result: {
      stateDirectory: storageStatus.stateDirectory,
      measuredAt,
      partial: false,
      allocation: 'blocks',
      scannedEntries: 248_716,
      entries,
      totals: { referencedBytes: bytes, uniqueAllocatedBytes: bytes, skippedEntries: 0 }
    }
  }
}

export const profileStorageLoaded = defineFixture({
  width: 1000,
  store: { settings, settingsSearchQuery: 'storage' },
  setup,
  render: () => <ProofPane />,
  interact: english
})
