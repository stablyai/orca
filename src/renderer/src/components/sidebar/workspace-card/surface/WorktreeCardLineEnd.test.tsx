// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/sidebar/bot-sidebar-view'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkerRowDisplay } from '#shared/settings/thread-row-display'
import type { Worktree } from '#shared/worktree/types'
import type { TitleStatus } from './worktree-card-title-status'
import { WorktreeCardLineEnd } from './WorktreeCardLineEnd'

const REPO: Repo = {
  id: 'repo-1',
  path: '/workspace/orca',
  displayName: 'orca',
  badgeColor: '#000',
  addedAt: 1
}

const WORKTREE: Worktree = {
  id: 'wt-1',
  displayName: 'Prepare release notes',
  repoId: REPO.id,
  path: '/workspace/orca/wt-1',
  branch: 'release-notes',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdWithAgent: 'claude'
}

function makeCard() {
  return {
    worktree: WORKTREE,
    visibleCardTitle: 'Prepare release notes',
    windowMarkerOwnerKey: null,
    lineageChildCount: 2,
    lineageCollapsed: true,
    onLineageToggle: vi.fn(),
    showDeleteQuickAction: false
  }
}

function makeStatus(overrides: Partial<TitleStatus> = {}): TitleStatus {
  return {
    v2: true,
    showStatus: true,
    offline: false,
    sleeping: false,
    vmState: null,
    vmFailure: null,
    exceptions: [],
    unread: false,
    pendingBrowserPrompt: false,
    lineageStatus: null,
    liveWork: 'working',
    ownAttention: null,
    at: 1_700_000_000_000,
    resolveTargets: () => [],
    agentRows: [],
    slotAgentSignals: {
      rootRows: [],
      childrenByParentPaneKey: new Map(),
      rootCount: 0,
      lines: [],
      allSignals: []
    },
    ...overrides
  }
}

function setWorkerDisplay(display: Partial<WorkerRowDisplay>, repos: Repo[] = [REPO]): void {
  useAppStore.setState({
    repos,
    botSidebarView: {
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      workerDisplay: {
        ...DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
        ...display
      }
    }
  })
}

function describedByElements(button: HTMLElement): HTMLElement[] {
  const ids = (button.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
  return ids.map((id) => {
    const matches = document.querySelectorAll(`[id="${CSS.escape(id)}"]`)
    expect(matches).toHaveLength(1)
    const match = matches[0]
    if (!(match instanceof HTMLElement)) {
      throw new Error(`Expected HTMLElement for described-by id ${id}`)
    }
    return match
  })
}

function accessibleText(el: HTMLElement): string {
  return el.getAttribute('aria-label') ?? el.textContent ?? ''
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('WorktreeCardLineEnd', () => {
  it.each([
    { label: 'agent icon enabled', display: { projectBadge: false, agentIcon: true } },
    { label: 'project badge enabled', display: { projectBadge: true, agentIcon: false } },
    { label: 'both icons enabled', display: { projectBadge: true, agentIcon: true } }
  ])(
    'keeps Working in the fold button description via an sr-only span when spinner moves onto leading icon ($label)',
    ({ display }) => {
      setWorkerDisplay(display)
      const { container } = render(
        <WorktreeCardLineEnd card={makeCard()} status={makeStatus({ liveWork: 'working' })} />
      )

      const foldButton = screen.getByRole('button', { name: 'Unfold Prepare release notes' })
      const describedEls = describedByElements(foldButton)
      expect(describedEls).toHaveLength(2)

      const workingLabel = getWorktreeStatusLabel('working')
      expect(describedEls.map(accessibleText).join(' ')).toBe(`2 workers ${workingLabel}`)

      const statusEl = describedEls[1]
      expect(statusEl.tagName).toBe('SPAN')
      expect(statusEl.classList.contains('sr-only')).toBe(true)
      expect(statusEl.textContent).toBe(workingLabel)
      expect(container.querySelector('[data-worktree-card-slot="working"]')).toBeNull()
    }
  )

  it('renders the visible end spinner with markId when both leading icons are hidden', () => {
    setWorkerDisplay({ projectBadge: false, agentIcon: false })
    const { container } = render(
      <WorktreeCardLineEnd card={makeCard()} status={makeStatus({ liveWork: 'working' })} />
    )

    const foldButton = screen.getByRole('button', { name: 'Unfold Prepare release notes' })
    const describedEls = describedByElements(foldButton)
    expect(describedEls).toHaveLength(2)

    const workingLabel = getWorktreeStatusLabel('working')
    expect(describedEls.map(accessibleText).join(' ')).toBe(`2 workers ${workingLabel}`)

    const visibleSlot = container.querySelector('[data-worktree-card-slot="working"]')
    expect(visibleSlot).not.toBeNull()
    expect(visibleSlot).toBe(describedEls[1])
    expect(visibleSlot?.getAttribute('role')).toBe('img')
    expect(visibleSlot?.getAttribute('aria-label')).toBe(workingLabel)
  })

  it('keeps non-working marks in the visible end slot even when leading icons are enabled', () => {
    setWorkerDisplay({ projectBadge: true, agentIcon: true })
    const { container } = render(
      <WorktreeCardLineEnd
        card={makeCard()}
        status={makeStatus({ liveWork: 'working', ownAttention: 'needs' })}
      />
    )

    const foldButton = screen.getByRole('button', { name: 'Unfold Prepare release notes' })
    const describedEls = describedByElements(foldButton)
    expect(describedEls).toHaveLength(2)

    const permissionLabel = getWorktreeStatusLabel('permission')
    expect(describedEls.map(accessibleText).join(' ')).toBe(`2 workers ${permissionLabel}`)

    const visibleSlot = container.querySelector('[data-worktree-card-slot="permission"]')
    expect(visibleSlot).not.toBeNull()
    expect(visibleSlot).toBe(describedEls[1])
  })
})
