import React from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import WorktreeCard from '../surface/WorktreeCard'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'

const now = Date.now()
const SEEDS: WorkspaceSeed[] = [
  { id: 'nt-active', name: 'main-workspace', agents: [], lastActivityMinutesAgo: 4 },
  { id: 'nt-inactive', name: 'sidebar-new-tab-button', agents: [], lastActivityMinutesAgo: 12 },
  {
    id: 'nt-needs',
    name: 'needs-review-session',
    agents: [{ agentType: 'codex', state: 'blocked', minutesAgo: 2, prompt: 'Confirm design' }],
    lastActivityMinutesAgo: 2
  }
]

const worktrees = new Map(SEEDS.map((seed) => [seed.id, makeWorktree(seed, now)]))

function setup(): void {
  seedWorkspaces(SEEDS, now)
  useAppStore.setState((state) => ({
    settings: {
      ...getDefaultSettings('/fixture'),
      ...state.settings,
      experimentalNewWorktreeCardStyle: true,
      worktreeCardDetailsRow: true,
      nativeChatProviders: {}
    },
    repos: [FIXTURE_REPO],
    activeWorktreeId: 'nt-active',
    detectedAgentIds: ['claude', 'codex'],
    isDetectingAgents: false,
    worktreesByRepo: {
      [FIXTURE_REPO.id]: [...worktrees.values()]
    }
  }))
}

function SidebarColumn({ tall = false }: { tall?: boolean }): React.JSX.Element {
  return (
    <div
      className={
        tall
          ? 'flex h-[380px] bg-background'
          : 'flex bg-worktree-sidebar text-worktree-sidebar-foreground'
      }
    >
      <div className="flex w-[280px] shrink-0 flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
        <WorktreeCard
          worktree={worktrees.get('nt-active')!}
          repo={FIXTURE_REPO}
          hideRepoBadge
          isActive
          contentIndent={20}
          flushSurface
          nativeDragEnabled={false}
        />
        <WorktreeCard
          worktree={worktrees.get('nt-inactive')!}
          repo={FIXTURE_REPO}
          hideRepoBadge
          isActive={false}
          contentIndent={20}
          flushSurface
          nativeDragEnabled={false}
        />
        <WorktreeCard
          worktree={worktrees.get('nt-needs')!}
          repo={FIXTURE_REPO}
          hideRepoBadge
          isActive={false}
          contentIndent={20}
          flushSurface
          nativeDragEnabled={false}
        />
      </div>
    </div>
  )
}

export const resting = defineFixture({
  width: 280,
  setup,
  render: () => <SidebarColumn />
})

export const triggerRevealed = defineFixture({
  width: 280,
  setup,
  render: () => <SidebarColumn />,
  interact: async (frame) => {
    const triggers = frame.querySelectorAll<HTMLButtonElement>(
      '[data-workspace-new-tab-quick-action]'
    )
    triggers[1]?.focus()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

export const menuOpen = defineFixture({
  width: 620,
  setup,
  render: () => <SidebarColumn tall />,
  interact: async (frame) => {
    const triggers = frame.querySelectorAll<HTMLButtonElement>(
      '[data-workspace-new-tab-quick-action]'
    )
    const trigger = triggers[1]
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    trigger?.click()
    for (let i = 0; i < 40; i += 1) {
      if (frame.ownerDocument.querySelector('[role="menu"]')) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
