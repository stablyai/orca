import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup/workspace-cleanup'
import WorkspaceCleanupDialog from './WorkspaceCleanupDialog'

const DAY_MS = 24 * 60 * 60_000
const NOW = Date.now()
const CANDIDATES: WorkspaceCleanupCandidate[] = Array.from({ length: 48 }, (_, index) => ({
  worktreeId: `sample::/sample/workspace-${index}`,
  repoId: 'sample',
  repoName: 'Example project',
  connectionId: null,
  executionHostId: 'local',
  displayName: `abandoned-experiment-${String(index + 1).padStart(2, '0')}`,
  branch: `feature/experiment-${index + 1}`,
  path: `/sample/workspace-${index}`,
  reasons: ['inactive'],
  blockers: index % 2 ? ['dirty-files'] : [],
  lastActivityAt: NOW - 46 * DAY_MS,
  git: {
    clean: index % 2 === 0,
    checkedAt: NOW,
    upstreamAhead: 0,
    upstreamBehind: 0,
    dirtyFileCount: index % 2
  },
  localContext: {
    terminalTabCount: 0,
    cleanEditorTabCount: 0,
    browserTabCount: 0,
    diffCommentCount: 0,
    newestDiffCommentAt: null
  },
  fingerprint: `sample-${index}`
}))

function setup(): void {
  document.documentElement.dataset.cleanupFixtureScanCalls = '0'
  window.api.workspaceCleanup.scan = async () => {
    const calls = Number(document.documentElement.dataset.cleanupFixtureScanCalls ?? 0) + 1
    document.documentElement.dataset.cleanupFixtureScanCalls = String(calls)
    return { scannedAt: Date.now(), candidates: CANDIDATES, errors: [] }
  }
  useAppStore.setState({
    workspaceCleanupScan: { scannedAt: Date.now(), candidates: CANDIDATES, errors: [] }
  })
}

function tick(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

export const recentSnapshot = defineFixture({
  width: 1000,
  store: {
    activeModal: 'workspace-cleanup',
    settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' }
  },
  setup,
  render: () => <WorkspaceCleanupDialog />
})

export const reopenedSelection = defineFixture({
  width: 1000,
  store: {
    activeModal: 'workspace-cleanup',
    settings: { ...getDefaultSettings('/sample'), uiLanguage: 'en' }
  },
  setup,
  render: () => <WorkspaceCleanupDialog />,
  interact: async (frame) => {
    await setRendererUiLanguage('en')
    await tick()
    const root = frame.ownerDocument
    root.querySelector<HTMLButtonElement>('[role="tab"][id$="local-files"]')?.click()
    await tick()
    root
      .querySelector<HTMLButtonElement>('[role="checkbox"][aria-label^="Select abandoned"]')
      ?.click()
    root.querySelector<HTMLButtonElement>('[aria-label="Expand details"]')?.click()
    await tick()
    const viewport = root.querySelector<HTMLDivElement>('[data-radix-scroll-area-viewport]')
    if (viewport) {
      viewport.scrollTop = 220
    }
    await tick()
    useAppStore.getState().closeModal()
    await new Promise((resolve) => setTimeout(resolve, 350))
    useAppStore.getState().openModal('workspace-cleanup')
    await tick()
  }
})
