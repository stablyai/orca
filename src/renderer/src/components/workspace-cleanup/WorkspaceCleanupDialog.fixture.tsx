import { defineFixture } from '@/component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup/workspace-cleanup'
import { wslDistroStoppedMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import WorkspaceCleanupDialog from './WorkspaceCleanupDialog'

function candidate(index: number): WorkspaceCleanupCandidate {
  return {
    worktreeId: `repo-local::/home/alex/src/feature_${index}`,
    repoId: 'repo-local',
    repoName: 'ledger',
    connectionId: null,
    displayName: `feature_${index}`,
    branch: `feature_${index}`,
    path: `/home/alex/src/feature_${index}`,
    reasons: ['merged'],
    blockers: [],
    lastActivityAt: Date.now() - index * 86_400_000,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null
    },
    git: { clean: true, upstreamAhead: 0, upstreamBehind: 0, checkedAt: Date.now() },
    fingerprint: `fp-${index}`
  }
}

const stoppedDistroScan = (repoCount: number) =>
  defineFixture({
    store: {
      activeModal: 'workspace-cleanup',
      // Why: opening during a scan adopts it instead of starting one the fixture can't serve.
      workspaceCleanupLoading: true,
      workspaceCleanupScan: {
        scannedAt: Date.now(),
        candidates: Array.from({ length: 12 }, (_, index) => candidate(index + 1)),
        errors: Array.from({ length: repoCount }, (_, index) => ({
          repoId: `repo-wsl-${index}`,
          repoName: `acme-billing-service-repo-${String(index + 1).padStart(4, '0')}`,
          message: wslDistroStoppedMessage('Ubuntu')
        }))
      }
    },
    render: () => <WorkspaceCleanupDialog />,
    interact: () => useAppStore.setState({ workspaceCleanupLoading: false })
  })

export const fewStoppedWslRepos = stoppedDistroScan(3)
export const tenStoppedWslRepos = stoppedDistroScan(10)
export const manyStoppedWslRepos = stoppedDistroScan(150)

function stoppedDistroCandidate(index: number, distro?: string): WorkspaceCleanupCandidate {
  const base = candidate(index)
  return {
    ...base,
    reasons: ['inactive'],
    blockers: ['wsl-stopped'],
    git: {
      clean: null,
      upstreamAhead: null,
      upstreamBehind: null,
      checkedAt: null,
      stoppedWslDistro: distro
    }
  }
}

export const stoppedDistroRows = defineFixture({
  store: {
    activeModal: 'workspace-cleanup',
    workspaceCleanupLoading: true,
    workspaceCleanupScan: {
      scannedAt: Date.now(),
      candidates: [
        stoppedDistroCandidate(1, 'Ubuntu-24.04'),
        stoppedDistroCandidate(2),
        candidate(3)
      ],
      errors: []
    }
  },
  render: () => <WorkspaceCleanupDialog />,
  interact: () => useAppStore.setState({ workspaceCleanupLoading: false })
})
