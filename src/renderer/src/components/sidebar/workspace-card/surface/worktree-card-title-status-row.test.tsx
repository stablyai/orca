// @vitest-environment happy-dom

import { render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { makeWorktree, type WorkspaceSeed } from '../../worktree-card-slot-fixture-seeds'
import { WorktreeCardTitleStatus } from './worktree-card-title-status-row'
import { WorktreeCardTitleStatusProvider } from './worktree-card-title-status'

const now = Date.now()

function minimalCard(seed: WorkspaceSeed): WorktreeCardController {
  return {
    worktree: makeWorktree(seed, now),
    showStatus: true,
    showInlineAgentList: false,
    lineageCollapsed: false,
    newCardStyleV2: true,
    inlineAgentRows: [],
    isRuntimeDisconnected: false,
    isSshDisconnected: false,
    agentActivityDisplayMode: 'compact',
    showLineageChildChip: false
  } as unknown as WorktreeCardController
}

function renderTitle(card: WorktreeCardController): HTMLElement {
  return render(
    <WorktreeCardTitleStatusProvider card={card} sleeping={false}>
      <WorktreeCardTitleStatus />
    </WorktreeCardTitleStatusProvider>
  ).container
}

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('draws the unread dot on a minimal card once every agent is idle', () => {
  const container = renderTitle(
    minimalCard({
      id: 'wt-aaa',
      name: 'AAA',
      agents: [],
      manualUnread: true,
      lastActivityMinutesAgo: 0
    })
  )
  expect(container.querySelector('[data-worktree-unread-alert]')).not.toBeNull()
})

it('draws no unread dot on a minimal card that has been read', () => {
  const container = renderTitle(
    minimalCard({
      id: 'wt-bbb',
      name: 'BBB',
      agents: [],
      lastActivityMinutesAgo: 0
    })
  )
  expect(container.querySelector('[data-worktree-unread-alert]')).toBeNull()
})
