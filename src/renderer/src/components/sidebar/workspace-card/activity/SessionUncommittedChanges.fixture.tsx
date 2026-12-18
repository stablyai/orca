import React from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { setRendererUiLanguage } from '@/i18n/i18n'
import WorktreeCard from '../surface/WorktreeCard'
import { SessionUncommittedChangesBadge } from './SessionUncommittedChangesBadge'
import {
  CHILD_WORKTREE,
  CLEAN_WORKTREE,
  HOVER_PREVIEW_FILES,
  MAIN_WORKTREE,
  MOCK_REPO,
  seedUncommittedSessionScenario
} from './session-uncommitted-changes-seeds.mocks'

function SidebarPreview({ includeClean = false }: { includeClean?: boolean }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
      <WorktreeCard
        worktree={MAIN_WORKTREE}
        repo={MOCK_REPO}
        isActive
        lineageChildCount={1}
        lineageCollapsed={false}
        nativeDragEnabled={false}
      />
      <WorktreeCard
        worktree={CHILD_WORKTREE}
        repo={MOCK_REPO}
        isActive={false}
        contentIndent={18}
        nativeDragEnabled={false}
      />
      {includeClean ? (
        <WorktreeCard
          worktree={CLEAN_WORKTREE}
          repo={MOCK_REPO}
          isActive={false}
          nativeDragEnabled={false}
        />
      ) : null}
    </div>
  )
}

function HoverPreviewRow({
  title,
  reply,
  age
}: {
  title: string
  reply: string
  age: string
}): React.JSX.Element {
  return (
    <div className="relative flex min-h-[260px] items-start gap-3 bg-worktree-sidebar p-3 text-worktree-sidebar-foreground">
      <div className="w-[310px] shrink-0">
        <div className="flex h-6 items-center gap-1 rounded-sm bg-worktree-sidebar-accent px-1 text-2xs leading-none">
          <AgentStateDot state="done" size="sm" title={null} />
          <AgentTypeIcon agentType="antigravity" size={13} />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-normal text-foreground">{title}</span>
            <span className="text-foreground/80"> - {reply}</span>
          </span>
          <SessionUncommittedChangesBadge
            files={HOVER_PREVIEW_FILES}
            highlighted
            defaultOpen
            side="right"
          />
          <span className="min-w-6 shrink-0 text-right text-3xs tabular-nums text-foreground/80">
            {age}
          </span>
        </div>
      </div>
    </div>
  )
}

export const expandedSidebar = defineFixture({
  width: 340,
  setup: () =>
    seedUncommittedSessionScenario({ mainDirty: true, childDirty: true, expandMain: true }),
  interact: async () => setRendererUiLanguage('en'),
  render: () => <SidebarPreview />
})

export const expandedHoverPreview = defineFixture({
  width: 640,
  setup: () =>
    seedUncommittedSessionScenario({ mainDirty: true, childDirty: true, expandMain: true }),
  interact: async () => setRendererUiLanguage('en'),
  render: () => (
    <HoverPreviewRow
      title="Quota reservation rollback"
      reply="Implemented rollback guard and unit tests"
      age="1h"
    />
  )
})

export const expandedHoverPreviewZh = defineFixture({
  width: 640,
  setup: () =>
    seedUncommittedSessionScenario({ mainDirty: true, childDirty: true, expandMain: true }),
  interact: async () => setRendererUiLanguage('zh'),
  render: () => (
    <HoverPreviewRow
      title="严格键校验与预扣回滚"
      reply="已完成配额预扣回滚逻辑与单测"
      age="1小时"
    />
  )
})

export const collapsedWorktrees = defineFixture({
  width: 340,
  setup: () =>
    seedUncommittedSessionScenario({ mainDirty: true, childDirty: true, expandMain: false }),
  interact: async () => setRendererUiLanguage('en'),
  render: () => <SidebarPreview includeClean />
})

export const afterCommitCleared = defineFixture({
  width: 340,
  setup: () =>
    seedUncommittedSessionScenario({ mainDirty: false, childDirty: false, expandMain: true }),
  interact: async () => setRendererUiLanguage('en'),
  render: () => <SidebarPreview />
})
