import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import { TaskPageGitLabItemList } from './ItemList'
import { TaskPageGitLabTodoList } from './TodoList'

const SAMPLE_ITEMS = [
  {
    id: 'item-1',
    repoId: 'repo-1',
    type: 'mr' as const,
    number: 142,
    title: 'Add retry backoff to webhook consumer',
    state: 'opened',
    updatedAt: '2026-11-18T14:20:00Z',
    url: 'https://gitlab.example.com/acme/widget-service/-/merge_requests/142'
  },
  {
    id: 'item-2',
    repoId: 'repo-1',
    type: 'issue' as const,
    number: 389,
    title: 'Fix pagination offset on archived invoice records',
    state: 'opened',
    updatedAt: '2026-11-17T09:15:00Z',
    url: 'https://gitlab.example.com/acme/widget-service/-/issues/389'
  },
  {
    id: 'item-3',
    repoId: 'repo-1',
    type: 'mr' as const,
    number: 138,
    title: 'Trim stale cache keys during nightly compaction job',
    state: 'merged',
    updatedAt: '2026-11-15T18:45:00Z',
    url: 'https://gitlab.example.com/acme/widget-service/-/merge_requests/138'
  },
  {
    id: 'item-4',
    repoId: 'repo-1',
    type: 'issue' as const,
    number: 381,
    title: 'Document custom timeout header for batch exports',
    state: 'closed',
    updatedAt: '2026-11-12T11:05:00Z',
    url: 'https://gitlab.example.com/acme/widget-service/-/issues/381'
  },
  {
    id: 'item-5',
    repoId: 'repo-1',
    type: 'mr' as const,
    number: 131,
    title: 'Validate CSV delimiter selection before upload starts',
    state: 'opened',
    updatedAt: '2026-11-10T16:30:00Z',
    url: 'https://gitlab.example.com/acme/widget-service/-/merge_requests/131'
  },
  {
    id: 'item-6',
    repoId: 'repo-1',
    type: 'issue' as const,
    number: 374,
    title: 'Clarify empty-state copy on billing summary table',
    state: 'opened',
    updatedAt: '2026-11-08T08:00:00Z',
    url: 'https://gitlab.example.com/acme/widget-service/-/issues/374'
  }
]

const SAMPLE_TODOS = [
  {
    id: 'todo-1',
    actionName: 'review_requested',
    targetType: 'MergeRequest',
    targetIid: 142,
    targetTitle: 'Add retry backoff to webhook consumer',
    projectPath: 'acme/widget-service',
    updatedAt: '2026-11-18T14:20:00Z',
    targetUrl: 'https://gitlab.example.com/acme/widget-service/-/merge_requests/142'
  },
  {
    id: 'todo-2',
    actionName: 'assigned',
    targetType: 'Issue',
    targetIid: 389,
    targetTitle: 'Fix pagination offset on archived invoice records',
    projectPath: 'acme/billing-api',
    updatedAt: '2026-11-17T09:15:00Z',
    targetUrl: 'https://gitlab.example.com/acme/billing-api/-/issues/389'
  },
  {
    id: 'todo-3',
    actionName: 'mentioned',
    targetType: 'MergeRequest',
    targetIid: 95,
    targetTitle: 'Update onboarding checklist for self-hosted runners',
    projectPath: 'acme/docs-site',
    updatedAt: '2026-11-16T12:10:00Z',
    targetUrl: 'https://gitlab.example.com/acme/docs-site/-/merge_requests/95'
  },
  {
    id: 'todo-4',
    actionName: 'build_failed',
    targetType: 'MergeRequest',
    targetIid: 131,
    targetTitle: 'Validate CSV delimiter selection before upload starts',
    projectPath: 'acme/widget-service',
    updatedAt: '2026-11-14T16:30:00Z',
    targetUrl: 'https://gitlab.example.com/acme/widget-service/-/merge_requests/131'
  },
  {
    id: 'todo-5',
    actionName: 'directly_addressed',
    targetType: 'Issue',
    targetIid: 374,
    targetTitle: 'Clarify empty-state copy on billing summary table',
    projectPath: 'acme/billing-api',
    updatedAt: '2026-11-11T08:00:00Z',
    targetUrl: 'https://gitlab.example.com/acme/billing-api/-/issues/374'
  },
  {
    id: 'todo-6',
    actionName: 'approval_required',
    targetType: 'MergeRequest',
    targetIid: 128,
    targetTitle: 'Rotate signing key schedule in staging config',
    projectPath: 'acme/platform-ops',
    updatedAt: '2026-11-09T19:40:00Z',
    targetUrl: 'https://gitlab.example.com/acme/platform-ops/-/merge_requests/128'
  }
]

function makeModel(): TaskPageComposerActionsModel {
  const fields = {
    gitlabItems: SAMPLE_ITEMS,
    gitlabLoading: false,
    gitlabError: null,
    gitlabEmptyState: { title: 'No items', description: 'Nothing here yet.' },
    displayedGitLabItems: SAMPLE_ITEMS,
    openGitLabDetailPage: () => {},
    handleUseGitLabItem: () => {},
    primaryRepo: { id: 'repo-1' },
    gitlabTodos: SAMPLE_TODOS,
    gitlabTodosLoading: false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: GitLab list components only read these fields in static fixtures.
  return fields as unknown as TaskPageComposerActionsModel
}

function Frame({
  height = 240,
  children
}: {
  height?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div style={{ height }} className="flex flex-col">
      <RailPage>
        <RailPageBody>{children}</RailPageBody>
      </RailPage>
    </div>
  )
}

function scrollTable(frame: HTMLElement, left: number, top = 0): void {
  const scroller = frame.querySelector<HTMLElement>('.rail-page-scroll-region')
  if (!scroller) {
    throw new Error('Expected .rail-page-scroll-region in fixture')
  }
  scroller.scrollLeft = left
  scroller.scrollTop = top
}

export const itemListNormal = defineFixture({
  width: 960,
  render: () => (
    <Frame>
      <TaskPageGitLabItemList model={makeModel()} />
    </Frame>
  )
})

export const itemListNarrow = defineFixture({
  width: 340,
  render: () => (
    <Frame>
      <TaskPageGitLabItemList model={makeModel()} />
    </Frame>
  )
})

export const itemListNarrowScrolled = defineFixture({
  width: 340,
  render: () => (
    <Frame height={180}>
      <TaskPageGitLabItemList model={makeModel()} />
    </Frame>
  ),
  interact: (frame) => {
    scrollTable(frame, 320, 0)
  }
})

export const itemListNarrowScrolledDown = defineFixture({
  width: 340,
  render: () => (
    <Frame height={150}>
      <TaskPageGitLabItemList model={makeModel()} />
    </Frame>
  ),
  interact: (frame) => {
    scrollTable(frame, 0, 120)
  }
})

export const todoListNormal = defineFixture({
  width: 960,
  render: () => (
    <Frame>
      <TaskPageGitLabTodoList model={makeModel()} />
    </Frame>
  )
})

export const todoListNarrow = defineFixture({
  width: 340,
  render: () => (
    <Frame>
      <TaskPageGitLabTodoList model={makeModel()} />
    </Frame>
  )
})

export const todoListNarrowScrolled = defineFixture({
  width: 340,
  render: () => (
    <Frame height={180}>
      <TaskPageGitLabTodoList model={makeModel()} />
    </Frame>
  ),
  interact: (frame) => {
    scrollTable(frame, 360, 0)
  }
})

export const todoListNarrowScrolledDown = defineFixture({
  width: 340,
  render: () => (
    <Frame height={150}>
      <TaskPageGitLabTodoList model={makeModel()} />
    </Frame>
  ),
  interact: (frame) => {
    scrollTable(frame, 0, 120)
  }
})
