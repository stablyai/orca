// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TaskPageComposerActionsModel } from '../use-task-page-composer-actions'
import type { LinearTeam } from '../../../../../shared/linear/workspace-types'

const { getStateMock } = vi.hoisted(() => ({ getStateMock: vi.fn() }))

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign(() => null, { getState: getStateMock })
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback?: string) => fallback ?? _key
}))
vi.mock('@/components/rail-page/RailPageHeader', async () => {
  const React = await import('react')
  return {
    RailPagePrimaryButton: ({
      label,
      'aria-label': ariaLabel,
      onClick,
      disabled
    }: {
      label: string
      'aria-label': string
      onClick: () => void
      disabled?: boolean
    }) =>
      React.createElement(
        'button',
        { type: 'button', 'aria-label': ariaLabel, onClick, disabled },
        label
      ),
    RailPageRefreshButton: () => null
  }
})
vi.mock('@/components/rail-page/RailPageSearch', () => ({ RailPageSearch: () => null }))
vi.mock('@/components/rail-page/RailPageToolbar', () => ({ RailPageViews: () => null }))
vi.mock('../ListBands', async () => {
  const React = await import('react')
  return {
    TaskPageListBands: ({ actions }: { actions?: React.ReactNode }) =>
      React.createElement('div', null, actions)
  }
})
vi.mock(
  '@/components/task-page/linear/filters/linear-issue-attribute-filter-dropdowns',
  async () => {
    return {
      default: ({
        render: renderFilter
      }: {
        render: (filter: React.ReactNode, pills: React.ReactNode) => React.ReactNode
      }) => renderFilter(null, null)
    }
  }
)

import { TaskPageLinearFilters } from './Filters'

const team: LinearTeam = { id: 'team-1', name: 'Engineering', key: 'ENG', workspaceId: 'w' }
const noop = (): void => {}

function createModel(
  selectedLinearProject: TaskPageComposerActionsModel['selectedLinearProject']
): TaskPageComposerActionsModel {
  const setNewLinearIssueProjectId = vi.fn()
  const setNewLinearIssueTeamId = vi.fn()
  const setNewLinearIssueOpen = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Filters reads only these UI fields; the full page model is not needed here.
  return {
    settings: null,
    setTaskResumeState: noop,
    linearModeOptions: [],
    linearTaskSourceContext: null,
    linearMode: 'issues',
    linearLoading: false,
    linearSearchInput: '',
    setLinearSearchInput: noop,
    setAppliedLinearSearch: noop,
    linearAttributeFilterWorkspaceId: 'w',
    linearAttributeFilter: undefined,
    setLinearRefreshNonce: noop,
    linearProjectSearchInput: '',
    setLinearProjectSearchInput: noop,
    setAppliedLinearProjectSearch: noop,
    linearProjectsLoading: false,
    selectedLinearProject,
    linearProjectDetailLoading: false,
    linearCustomViewsLoading: false,
    linearCustomViewContentsLoading: false,
    selectLinearMode: noop,
    availableTeams: [team],
    linearTeamSelection: new Set<string>(),
    linearTeamOptions: [team],
    linearAttributePrimaryTeam: null,
    applyLinearAttributeFilter: noop,
    showLinearAttributeFilters: false,
    setNewLinearProjectOpen: noop,
    setNewLinearProjectName: noop,
    setNewLinearProjectDescription: noop,
    setNewLinearProjectContent: noop,
    setNewLinearProjectTeamId: noop,
    setNewLinearProjectLeadId: noop,
    setNewLinearProjectMemberIds: noop,
    setNewLinearProjectLabelIds: noop,
    setNewLinearProjectPriority: noop,
    setNewLinearProjectStartDate: noop,
    setNewLinearProjectTargetDate: noop,
    setNewLinearIssueOpen,
    setNewLinearIssueTitle: noop,
    setNewLinearIssueBody: noop,
    setNewLinearIssueTeamId,
    setNewLinearIssueProjectId
  } as unknown as TaskPageComposerActionsModel
}

beforeEach(() => {
  getStateMock.mockReset()
  getStateMock.mockReturnValue({ newLinearIssueDraft: null })
})
afterEach(cleanup)

it('leaves the project untouched when opening a fresh issue outside a project', () => {
  const model = createModel(null)
  render(<TaskPageLinearFilters model={model} />)

  fireEvent.click(screen.getByRole('button', { name: 'New Linear issue' }))

  expect(model.setNewLinearIssueTeamId).toHaveBeenCalledWith('team-1')
  expect(model.setNewLinearIssueProjectId).not.toHaveBeenCalled()
  expect(model.setNewLinearIssueOpen).toHaveBeenCalledWith(true)
})

it('preselects the project when opening a fresh issue from a project', () => {
  const model = createModel({
    id: 'project-1',
    workspaceId: 'w',
    name: 'Launch',
    teams: [{ id: 'team-1', name: 'Engineering', key: 'ENG' }]
  } as TaskPageComposerActionsModel['selectedLinearProject'])
  render(<TaskPageLinearFilters model={model} />)

  fireEvent.click(screen.getByRole('button', { name: 'New Linear issue' }))

  expect(model.setNewLinearIssueProjectId).toHaveBeenCalledWith('project-1')
})
