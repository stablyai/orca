import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSection } from '../section-layout/SettingsSection'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { getDefaultWorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupReport } from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { useAppStore } from '@/store'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { WorkspaceCleanupSettingsPane } from './WorkspaceCleanupSettingsPane'

const settings = {
  ...getDefaultSettings('/Users/test'),
  uiLanguage: 'en' as const,
  workspaceCleanupPolicy: {
    ...getDefaultWorkspaceCleanupRules(),
    merged: { enabled: true },
    inactive: {
      enabled: true,
      afterDays: 14,
      action: 'delete' as const,
      discardLocalChanges: false
    }
  }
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

function setup(): void {
  document.documentElement.dataset.cleanupPreviewCalls = '0'
  Object.assign(window.api, {
    runtime: {
      ...window.api.runtime,
      call: async ({ method }: { method: string }) => {
        if (method === 'settings.get') {
          return { id: 'fixture', ok: true, result: { settings: useAppStore.getState().settings } }
        }
        if (method === 'workspaceCleanup.preview') {
          const count = Number(document.documentElement.dataset.cleanupPreviewCalls ?? 0) + 1
          document.documentElement.dataset.cleanupPreviewCalls = String(count)
        }
        return {
          id: 'fixture',
          ok: true,
          result:
            method === 'workspaceCleanup.report' ? report : { evaluatedAt: Date.now(), rows: [] }
        }
      }
    }
  })
}

function Pane(): React.JSX.Element {
  const current = useAppStoreKey('settings')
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

async function english(): Promise<void> {
  await setRendererUiLanguage('en')
  await settle()
}

export const draftChanges = defineFixture({
  width: 820,
  store: { settings },
  setup,
  render: () => <Pane />,
  interact: async (frame) => {
    await english()
    const document = frame.ownerDocument
    document
      .querySelector<HTMLButtonElement>('[role="switch"][aria-label="Delete unchanged workspaces"]')
      ?.click()
    document
      .querySelector<HTMLButtonElement>(
        '[role="checkbox"][aria-label="Discard local changes in abandoned workspaces"]'
      )
      ?.click()
    await settle()
  }
})

export const discardConfirmationEmpty = defineFixture({
  width: 820,
  store: { settings },
  setup,
  render: () => <Pane />,
  interact: async (frame) => {
    await english()
    const document = frame.ownerDocument
    document
      .querySelector<HTMLButtonElement>(
        '[role="checkbox"][aria-label="Discard local changes in abandoned workspaces"]'
      )
      ?.click()
    await settle()
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Apply changes')
      ?.click()
    await settle()
  }
})

export const staleDiscardConfirmation = defineFixture({
  width: 820,
  store: { settings },
  setup,
  render: () => <Pane />,
  interact: async (frame) => {
    await english()
    const document = frame.ownerDocument
    document
      .querySelector<HTMLButtonElement>(
        '[role="checkbox"][aria-label="Discard local changes in abandoned workspaces"]'
      )
      ?.click()
    await settle()
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Apply changes')
      ?.click()
    await settle()
    useAppStore.setState((state) => {
      const current = state.settings
      if (!current) {
        return state
      }
      const rules = current.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
      return {
        settings: {
          ...current,
          workspaceCleanupPolicy: { ...rules, inactive: { ...rules.inactive, afterDays: 1 } }
        }
      }
    })
    await settle()
    Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Allow discarding local changes')
      ?.click()
    await settle()
  }
})
