import React from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import { FIXTURE_REPO, makeWorktree, seedWorkspaces } from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from './WorktreeCard'
import {
  getWorkspaceReferenceLinearWorkspaceId,
  getWorkspaceReferenceRequest
} from '../review/workspace-reference-details'
import { getWorkspaceAttachmentSourceContext } from '../review/workspace-attachment-source-result'
import { getTaskSourceCacheScope } from '../../../../../../shared/work-items/task-source-context'

// Minimal cards: hovering the PR or Linear icon opens that item's details.
const now = Date.now()
const REPO = {
  ...FIXTURE_REPO,
  gitRemoteIdentity: {
    canonicalKey: 'github.com/example/sample',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/example/sample.git'
  }
}
const PR_URL = 'https://github.com/example/sample/pull/412'
const LINEAR: LinearIssue = {
  id: 'issue-1',
  identifier: 'ENG-128',
  title: 'Show linked item details on hover',
  url: 'https://linear.app/example/issue/ENG-128',
  state: { name: 'In Progress', type: 'started', color: '#f2c94c' },
  team: { id: 'team-1', name: 'Engineering', key: 'ENG' },
  labels: [],
  labelIds: [],
  priority: 2,
  updatedAt: new Date(now).toISOString()
}
const SEED = { id: 'rh-card', name: 'linked-item-hover', agents: [], lastActivityMinutesAgo: 9 }
const worktree: Worktree = {
  ...makeWorktree(SEED, now),
  linkedLinearIssue: LINEAR.identifier,
  linkedItems: [
    { provider: 'github', type: 'pr', number: 412, url: PR_URL },
    {
      provider: 'linear',
      type: 'issue',
      number: 0,
      identifier: LINEAR.identifier,
      url: LINEAR.url
    }
  ]
}

function setup(): void {
  seedWorkspaces([SEED], now)
  const reviewKey = getWorkspaceReferenceRequest(worktree.linkedItems![0], worktree, REPO).key
  const source = getWorkspaceAttachmentSourceContext('linear', REPO, worktree)
  const linearScope = `${getWorkspaceReferenceLinearWorkspaceId(null, source)}::${LINEAR.identifier}`
  const linearKey = source ? `${getTaskSourceCacheScope(source)}::${linearScope}` : linearScope
  // Hovering reads fresh details; the fixture has no runtime, so the seeded caches answer.
  const stub: Pick<AppState, 'fetchHostedReviewForBranch'> = {
    fetchHostedReviewForBranch: async () => null
  }
  useAppStore.setState(stub)
  useAppStore.setState((state) => ({
    settings: state.settings
      ? {
          ...state.settings,
          experimentalNewWorktreeCardStyle: true,
          experimentalWorktreeCardV2: true,
          worktreeCardDetailsRow: true
        }
      : null,
    repos: [REPO],
    worktreeCardProperties: ['status', 'pr', 'linear-issue', 'comment'],
    worktreesByRepo: { [REPO.id]: [worktree] },
    linearIssueCache: {
      [LINEAR.identifier]: { data: LINEAR, fetchedAt: now },
      [linearKey]: { data: LINEAR, fetchedAt: now }
    },
    hostedReviewCache: {
      [reviewKey]: {
        fetchedAt: now,
        data: {
          provider: 'github',
          number: 412,
          title: 'Show linked item details on hover',
          url: PR_URL,
          state: 'merged',
          status: 'success',
          updatedAt: new Date(now).toISOString(),
          mergeable: 'MERGEABLE'
        }
      }
    }
  }))
}

// A rename error keeps the whole-card hover on Minimal cards; the icon hover must win over it.
const renameErrorWorktree: Worktree = {
  ...worktree,
  firstAgentMessageRenameError: 'Usage limit reached'
}

const renderCard = (card: Worktree) => (): React.JSX.Element => (
  <div className="bg-worktree-sidebar py-1.5 pb-56 text-worktree-sidebar-foreground">
    <WorktreeCard worktree={card} repo={REPO} hideRepoBadge isActive={false} flushSurface />
  </div>
)
const render = renderCard(worktree)

function hover(selector: string) {
  return async (frame: HTMLElement): Promise<void> => {
    const target = frame.querySelector<HTMLElement>(selector)
    const rect = target?.getBoundingClientRect()
    const at = { pointerType: 'mouse', clientX: rect?.x ?? 0, clientY: rect?.y ?? 0 }
    target?.dispatchEvent(new PointerEvent('pointerenter', at))
    target?.dispatchEvent(new PointerEvent('pointermove', { ...at, bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
}

export const card = defineFixture({ width: 280, setup, render })
export const prHover = defineFixture({
  width: 280,
  setup,
  render,
  interact: hover('[data-worktree-title-pr-slot]')
})
export const linearHover = defineFixture({
  width: 280,
  setup,
  render,
  interact: hover('[data-workspace-reference-stack="linear"]')
})
export const prHoverNarrow = defineFixture({ ...prHover, width: 200 })
export const prHoverWithRenameError = defineFixture({
  ...prHover,
  render: renderCard(renameErrorWorktree)
})
