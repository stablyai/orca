import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import { useAppStore } from '@/store'
import { issueCacheKey } from '@/store/github/cache/cache-identity'
import { FIXTURE_REPO, makeWorktree } from '../../sidebar/worktree-card-slot-fixture-seeds'
import { BrowserNewTabPage } from './BrowserNewTabPage'

const TITLES = [
  'Example Domain',
  'Issues',
  'Design system documentation and guidelines',
  'Docs',
  'Staging dashboard'
]

function history(count: number): BrowserHistoryEntry[] {
  return TITLES.slice(0, count).map((title, index) => ({
    url: `https://site-${index}.example.com/`,
    normalizedUrl: `https://site-${index}.example.com`,
    title,
    lastVisitedAt: Date.now() - index * 60_000,
    visitCount: 10 - index
  }))
}

const workspace = {
  ...makeWorktree({ id: 'new-tab', name: 'fix-login-flow', agents: [] }, Date.now()),
  linkedIssue: 7
}

function seedLinkedIssue(): void {
  useAppStore.setState((state) => ({
    fetchHostedReviewForBranch: async () => null,
    repos: [FIXTURE_REPO],
    worktreesByRepo: { [FIXTURE_REPO.id]: [workspace] },
    issueCache: {
      [issueCacheKey({
        repoPath: FIXTURE_REPO.path,
        repoId: FIXTURE_REPO.id,
        issueNumber: 7,
        settings: state.settings,
        connectionId: null,
        executionHostId: null,
        hasRepoOwner: true
      })]: {
        data: {
          number: 7,
          title: 'Login flow loops',
          state: 'open',
          url: 'https://example.com/org/repo/issues/7',
          labels: []
        },
        fetchedAt: Date.now()
      }
    }
  }))
}

function newTabFixture(siteCount: number, width: number, setup?: () => void) {
  return defineFixture({
    width,
    setup,
    store: { persistedUIReady: true, browserUrlHistory: history(siteCount) },
    render: () => (
      <div className="relative bg-background" style={{ height: 420 }}>
        <BrowserNewTabPage worktreeId={workspace.id} onOpenUrl={() => {}} importProfileId={null} />
      </div>
    )
  })
}

export const empty = newTabFixture(0, 900)
export const oneSite = newTabFixture(1, 900)
export const fiveSites = newTabFixture(5, 900)
export const threeSitesNarrow = newTabFixture(3, 360)
export const oneSiteNarrowest = newTabFixture(1, 250)
export const withLinkedIssue = newTabFixture(2, 900, seedLinkedIssue)
