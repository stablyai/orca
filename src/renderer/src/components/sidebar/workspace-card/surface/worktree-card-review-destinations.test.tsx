// @vitest-environment happy-dom

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { getWorkspaceReferenceRequest } from '../review/workspace-reference-details'
import { getWorktreeReviewCacheKeys } from '../review/worktree-card-pr-derivation'
import WorktreeCard from './WorktreeCard'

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

it('keeps the live review in the title and the other stored review in the hover', async () => {
  // The workspace kept its merged PR as a stored link; the branch now has a newer open PR.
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
    worktreeCardsIntroChoice: 'v2',
    worktreeCardProperties: ['status', 'pr'],
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: [worktree] },
    hostedReviewCache: {
      [getWorkspaceReferenceRequest(stored, worktree, REPO).key]: {
        fetchedAt: NOW,
        data: review(801, OLD_URL, 'merged')
      },
      [hostedReviewCacheKey]: {
        fetchedAt: NOW,
        branchLookupGitHubPRNumber: 802,
        data: review(802, LIVE_URL, 'open')
      }
    }
  })

  const { container } = render(
    <TooltipProvider>
      <WorktreeCard worktree={worktree} repo={REPO} isActive={false} nativeDragEnabled={false} />
    </TooltipProvider>
  )

  const titleLink = container.querySelector<HTMLAnchorElement>('[data-worktree-title-pr-slot] a')
  expect(titleLink?.getAttribute('href')).toBe(LIVE_URL)

  // The details hover opens after the pointer rests on the card's identity.
  const trigger = container.querySelector('[data-slot="hover-card-trigger"]')
  expect(trigger).not.toBeNull()
  fireEvent.pointerEnter(trigger!)
  fireEvent.pointerMove(trigger!, { clientX: 5, clientY: 5, pointerType: 'mouse', buttons: 0 })
  await waitFor(
    () => {
      const hover = document.body.querySelector('[data-workspace-hover-linked-items]')
      const hrefs = [...(hover?.querySelectorAll('a[href]') ?? [])].map((a) =>
        a.getAttribute('href')
      )
      expect(hrefs).toContain(OLD_URL)
      expect(hrefs).toContain(LIVE_URL)
    },
    { timeout: 15000 }
  )
})
