// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getWorkspaceReferenceRequest } from '../review/workspace-reference-details'
import { getWorktreeReviewCacheKeys } from '../review/worktree-card-pr-derivation'
import WorktreeCard from './WorktreeCard'

// The hover content loads lazily; a cold import must not count against the hover wait.
beforeAll(async () => {
  await import('../details/WorktreeCardHoverContent')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const REPO: Repo = {
  id: 'repo',
  path: '/repo',
  displayName: 'Sample',
  badgeColor: '',
  addedAt: 1,
  gitRemoteIdentity: {
    canonicalKey: 'github.com/example/sample',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/example/sample.git'
  }
}
const OLD_URL = 'https://github.com/example/sample/pull/801'
const LIVE_URL = 'https://github.com/example/sample/pull/802'
const NOW = Date.UTC(2026, 11, 1)

function review(number: number, url: string, state: HostedReviewInfo['state']): HostedReviewInfo {
  return {
    provider: 'github',
    number,
    title: `Change ${number}`,
    url,
    state,
    status: 'success',
    mergeable: 'MERGEABLE',
    updatedAt: '2026-12-01T00:00:00.000Z'
  }
}

type CacheEntry = AppState['hostedReviewCache'][string]

// The workspace kept its merged PR as a stored link; the branch's own lookup found another review.
function renderCard(liveEntry: CacheEntry, style: 'v1' | 'v2'): HTMLElement {
  const stored = { provider: 'github' as const, type: 'pr' as const, number: 801, url: OLD_URL }
  const worktree = makeWorktree({
    id: `${REPO.id}::/repo/feature`,
    repoId: REPO.id,
    displayName: 'feature',
    linkedItems: [stored]
  })
  const settings = getDefaultSettings('/home/test')
  // Only the clock is fixed, so the seeded reads stay fresh while hover timers still run.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  const { hostedReviewCacheKey } = getWorktreeReviewCacheKeys(worktree, REPO, settings)
  useAppStore.setState({
    settings,
    worktreeCardsIntroChoice: style,
    worktreeCardProperties: ['status', 'pr'],
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: [worktree] },
    hostedReviewCache: {
      [getWorkspaceReferenceRequest(stored, worktree, REPO).key]: {
        fetchedAt: NOW,
        data: review(801, OLD_URL, 'merged')
      },
      [hostedReviewCacheKey]: liveEntry
    }
  })
  return render(
    <TooltipProvider>
      <WorktreeCard worktree={worktree} repo={REPO} isActive={false} nativeDragEnabled={false} />
    </TooltipProvider>
  ).container
}

// The details hover opens after the pointer rests on the card's identity.
// The hover intent ignores a move to the last seen position, so each open uses a new one.
let pointerX = 0

async function openHoverRows(container: HTMLElement, count: number): Promise<HTMLElement[]> {
  pointerX += 7
  const trigger = container.querySelector('[data-slot="hover-card-trigger"]')
  expect(trigger).not.toBeNull()
  fireEvent.pointerEnter(trigger!)
  fireEvent.pointerMove(trigger!, {
    clientX: pointerX,
    clientY: 5,
    pointerType: 'mouse',
    buttons: 0
  })
  let rows: HTMLElement[] = []
  await waitFor(
    () => {
      rows = [...document.body.querySelectorAll<HTMLElement>('[data-workspace-hover-reference]')]
      expect(rows).toHaveLength(count)
    },
    // The hover opens after its rest delay; leave room for a busy test host.
    { timeout: 15000 }
  )
  return rows
}

async function findUnlinkItem(row: HTMLElement): Promise<HTMLElement> {
  fireEvent.keyDown(within(row).getByRole('button', { name: 'More PR actions' }), { key: 'Enter' })
  return screen.findByRole('menuitem', { name: /^Unlink PR from workspace/ })
}

const hrefsIn = (row: HTMLElement): (string | null)[] =>
  [...row.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))

it('shows the live review in the Minimal title and lists both reviews in its hover', async () => {
  const container = renderCard(
    {
      fetchedAt: NOW,
      branchLookupGitHubPRNumber: 802,
      data: review(802, LIVE_URL, 'open')
    },
    'v2'
  )

  const titleLink = container.querySelector<HTMLAnchorElement>('[data-worktree-title-pr-slot] a')
  expect(titleLink?.getAttribute('href')).toBe(LIVE_URL)
  expect(hrefsIn(container)).not.toContain(OLD_URL)

  const [liveRow, storedRow] = await openHoverRows(container, 2)
  expect(hrefsIn(liveRow)).toContain(LIVE_URL)
  expect(hrefsIn(storedRow)).toContain(OLD_URL)
  expect(await findUnlinkItem(liveRow)).toBeTruthy()
})

it('keeps both review destinations and GitHub live unlink in the PR-focused hover', async () => {
  const container = renderCard(
    {
      fetchedAt: NOW,
      branchLookupGitHubPRNumber: 802,
      data: review(802, LIVE_URL, 'open')
    },
    'v1'
  )

  const [liveRow, storedRow] = await openHoverRows(container, 2)
  expect(hrefsIn(liveRow)).toContain(LIVE_URL)
  expect(hrefsIn(storedRow)).toContain(OLD_URL)
  // A GitHub live review can still be hidden from the card by unlinking it.
  expect(await findUnlinkItem(liveRow)).toBeTruthy()
})

it.each(['v1', 'v2'] as const)(
  'offers no unlink on a live review row that has no stored link to drop (%s)',
  async (style) => {
    const bitbucketUrl = 'https://bitbucket.org/example/sample/pull-requests/55'
    const container = renderCard(
      {
        fetchedAt: NOW,
        data: { ...review(55, bitbucketUrl, 'open'), provider: 'bitbucket' }
      },
      style
    )

    const [liveRow, storedRow] = await openHoverRows(container, 2)
    expect(hrefsIn(liveRow)).toContain(bitbucketUrl)
    // Bitbucket rows have no Open in Orca, so without Unlink the live row has no menu at all.
    expect(within(liveRow).queryByRole('button', { name: 'More PR actions' })).toBeNull()
    // The stored link keeps its own removal.
    expect(await findUnlinkItem(storedRow)).toBeTruthy()
  }
)
