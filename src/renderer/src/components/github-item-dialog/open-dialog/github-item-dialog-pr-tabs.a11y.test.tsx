// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { GitHubItemDialogPRTabs } from './github-item-dialog-pr-tabs'

vi.mock(
  '@/components/right-sidebar/checks-panel/presentation/checks-panel-loading-announcement',
  () => ({
    ChecksPanelLoadingAnnouncement: () => null
  })
)
vi.mock('../inspect-pull-request/checks-tab', () => ({ ChecksTab: () => null }))
vi.mock('../discuss-item/conversation-tab', () => ({ ConversationTab: () => null }))
vi.mock('../inspect-pull-request/pr-files-combined-diff-viewer', () => ({
  PRFilesCombinedDiffViewer: () => null
}))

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

it('names the detail tab bar for screen readers', () => {
  render(
    <GitHubItemDialogPRTabs
      workItem={pullRequest}
      displayWorkItem={null}
      repoPath={null}
      effectiveRepoId="repo"
      details={null}
      detailsCacheKey={null}
      loading={false}
      detailsLoaded
      localState="open"
      onStateChange={() => {}}
      onMutated={() => {}}
      onCommentAdded={() => {}}
      tab="conversation"
      setTab={() => {}}
      pendingViewedPaths={new Set()}
      onViewedChange={async () => true}
    />
  )
  expect(screen.getByRole('tablist', { name: 'Pull request' })).toBeTruthy()
})
