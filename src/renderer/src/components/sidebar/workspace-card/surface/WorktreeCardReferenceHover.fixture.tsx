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
} from '@/lib/workspace/references/workspace-reference-details'
import { getWorkspaceAttachmentSourceContext } from '@/lib/workspace/references/workspace-attachment-source-result'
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

const render = (): React.JSX.Element => (
  <div className="bg-worktree-sidebar py-1.5 pb-56 text-worktree-sidebar-foreground">
    <WorktreeCard worktree={worktree} repo={REPO} hideRepoBadge isActive={false} flushSurface />
  </div>
)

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

const MULTI_PR_SEED = {
  id: 'rh-multi-pr',
  name: 'cleanup-folder-struct',
  agents: [],
  lastActivityMinutesAgo: 5
}
const MULTI_PR_SPECS = [
  {
    number: 33004,
    title: 'refactor: colocate remote workspace sync handlers under host-scoped modules',
    state: 'merged' as const,
    status: 'success' as const
  },
  {
    number: 33024,
    title: 'refactor: colocate remote terminal lifecycle helpers and clean up barrel exports',
    state: 'merged' as const,
    status: 'success' as const
  },
  {
    number: 33390,
    title: 'refactor: group mobile sidebar navigation and workspace card presentation',
    state: 'open' as const,
    status: 'failure' as const
  },
  {
    number: 33482,
    title: 'refactor(native-chat): group streaming tool call renderers by domain',
    state: 'open' as const,
    status: 'pending' as const
  },
  {
    number: 33497,
    title: 'refactor: group native chat composer attachments and draft persistence',
    state: 'open' as const,
    status: 'success' as const
  },
  {
    number: 33566,
    title: 'refactor: group PTY binary framing and reconnect recovery helpers',
    state: 'draft' as const,
    status: 'neutral' as const
  },
  {
    number: 33586,
    title: 'refactor: group renderer sidebar workspace-card hover and metadata badges',
    state: 'merged' as const,
    status: 'success' as const
  },
  {
    number: 33665,
    title: 'refactor(renderer): group source-control diff toolbar and review controls',
    state: 'merged' as const,
    status: 'success' as const
  }
]
const multiPrWorktree: Worktree = {
  ...makeWorktree(MULTI_PR_SEED, now),
  linkedItems: MULTI_PR_SPECS.map((spec) => ({
    provider: 'github' as const,
    type: 'pr' as const,
    number: spec.number,
    url: `https://github.com/example/sample/pull/${spec.number}`
  }))
}

function setupMultiPr(): void {
  seedWorkspaces([MULTI_PR_SEED], now)
  const stub: Pick<AppState, 'fetchHostedReviewForBranch'> = {
    fetchHostedReviewForBranch: async () => null
  }
  useAppStore.setState(stub)
  const hostedReviewCache = Object.fromEntries(
    MULTI_PR_SPECS.map((spec, index) => {
      const item = multiPrWorktree.linkedItems![index]
      const key = getWorkspaceReferenceRequest(item, multiPrWorktree, REPO).key
      return [
        key,
        {
          fetchedAt: now,
          data: {
            provider: 'github' as const,
            number: spec.number,
            title: spec.title,
            url: item.url!,
            state: spec.state,
            status: spec.status,
            updatedAt: new Date(now).toISOString(),
            mergeable: 'MERGEABLE' as const
          }
        }
      ]
    })
  )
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
    worktreesByRepo: { [REPO.id]: [multiPrWorktree] },
    hostedReviewCache
  }))
}

export const multiPrHover = defineFixture({
  width: 280,
  setup: setupMultiPr,
  render: () => (
    <div className="bg-worktree-sidebar py-1.5 pb-[29rem] text-worktree-sidebar-foreground">
      <WorktreeCard
        worktree={multiPrWorktree}
        repo={REPO}
        hideRepoBadge
        isActive={false}
        flushSurface
      />
    </div>
  ),
  interact: hover('[data-worktree-title-pr-slot]')
})
