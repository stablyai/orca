import type { WorkspaceCleanupScheduleStatus } from '../../../../../shared/workspace-cleanup/workspace-cleanup-schedule'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { getDefaultWorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupReport } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'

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

const scheduleStatus: WorkspaceCleanupScheduleStatus = {
  schedule: { mode: 'daily', dailyTime: '03:00', onlyWhenIdle: true, idleMinutes: 10 },
  idleSupported: true,
  waitingFor: 'idle',
  nextRunAt: report.nextRunAt
}

function setup(): void {
  Object.assign(window.api, {
    runtime: {
      ...window.api.runtime,
      call: async ({ method }: { method: string }) => ({
        id: 'fixture',
        ok: true,
        result:
          method === 'workspaceCleanup.schedule'
            ? scheduleStatus
            : method === 'workspaceCleanup.report'
              ? report
              : { evaluatedAt: 0, rows: [] }
      })
    }
  })
}

function Pane(): React.JSX.Element {
  const current = useAppStoreKey('settings')
  return (
    <WorkspaceCleanupSettingsPane
      hostScope={{ target: { kind: 'local' }, available: true }}
      settings={current}
      updateSettings={(updates) =>
        useAppStore.setState((state) =>
          state.settings ? { settings: { ...state.settings, ...updates } } : state
        )
      }
    />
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
    <div className="h-[840px] space-y-6 overflow-y-auto">
      <Pane />
    </div>
  )
}

async function english(): Promise<void> {
  await setRendererUiLanguage('en')
  await settle()
}

export const scheduleNightIdle = defineFixture({
  width: 1000,
  store: { settings, settingsSearchQuery: 'schedule' },
  setup,
  render: () => <ProofPane />,
  interact: english
})
