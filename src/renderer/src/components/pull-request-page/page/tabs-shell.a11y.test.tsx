// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { PullRequestPageTabs } from './tabs-shell'

vi.mock(
  '@/components/right-sidebar/checks-panel/presentation/checks-panel-loading-announcement',
  () => ({ ChecksPanelLoadingAnnouncement: () => null })
)
vi.mock('../conversation/tab', () => ({ ConversationTab: () => null }))
vi.mock('../checks/tab', () => ({ ChecksTab: () => null }))
vi.mock('../files/combined-diff-viewer', () => ({ PRFilesCombinedDiffViewer: () => null }))
vi.mock('../files/files-loading', () => ({ PRFilesLoading: () => null }))

afterEach(cleanup)

const pullRequest: GitHubWorkItem = {
  id: 'pr-1',
  type: 'pr',
  number: 1,
  title: 'PR 1',
  state: 'open',
  url: '',
  labels: [],
  updatedAt: '',
  author: null,
  repoId: 'repo'
}

it('names the pull request tab bar for screen readers', () => {
  render(
    <PullRequestPageTabs
      tab="conversation"
      onTabChange={() => {}}
      workItem={pullRequest}
      displayWorkItem={null}
      repoPath={null}
      effectiveRepoId="repo"
      projectOrigin={undefined}
      body=""
      comments={[]}
      files={[]}
      filesUnavailable={false}
      checks={[]}
      loading={false}
      detailsLoaded
      details={null}
      detailsCacheKey={null}
      pendingViewedPaths={new Set()}
      invalidateCurrentDetailsCache={() => {}}
      appendOptimisticComment={() => {}}
      handlePRFileViewedChange={async () => true}
      statusStrip={null}
      fixChecksRequested={false}
      onFixChecksRequestHandled={() => {}}
      onFixingChecksChange={() => {}}
    />
  )
  expect(screen.getByRole('tablist', { name: 'Pull Request' })).toBeTruthy()
})
