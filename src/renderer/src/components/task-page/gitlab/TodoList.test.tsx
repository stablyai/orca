// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getTaskProjectPickerGroups } from '../../../../../shared/work-items/task-repo-selection'
import { getRepoBackedTaskEmptyState } from '../task-page-empty-state'
import { TaskPageGitLabTodoList } from './TodoList'

afterEach(() => {
  cleanup()
})

describe('TaskPageGitLabTodoList', () => {
  it('shows the folder-only explanation when only folder projects exist', () => {
    const folderRepo: Repo = {
      id: 'folder-polyrepo',
      path: '/workspace/polyrepo',
      displayName: 'polyrepo',
      badgeColor: '#3b82f6',
      addedAt: 1,
      kind: 'folder'
    }
    const ineligibleFolderGroups = getTaskProjectPickerGroups([folderRepo])
    const gitlabEmptyState = getRepoBackedTaskEmptyState({
      provider: 'gitlab',
      selectedRepoCount: 0,
      folderOnlyProjectCount: ineligibleFolderGroups.length,
      gitlabView: 'todos'
    })

    render(
      <TaskPageGitLabTodoList
        model={{
          primaryRepo: undefined,
          eligibleRepos: [],
          ineligibleFolderGroups,
          gitlabEmptyState,
          gitlabTodos: [],
          gitlabTodosLoading: false,
          gitlabTodosError: null
        }}
      />
    )

    expect(screen.getByText('Folder projects have no task source')).toBeTruthy()
    expect(
      screen.getByText(
        'Add nested Git repositories as projects or convert the folder to a Multi-Repo Project to see their tasks here.'
      )
    ).toBeTruthy()
    expect(screen.queryByText('Select a project so we can authenticate to GitLab.')).toBeNull()
  })

  it('asks the user to select a project when no folder-only projects exist', () => {
    const gitlabEmptyState = getRepoBackedTaskEmptyState({
      provider: 'gitlab',
      selectedRepoCount: 0,
      folderOnlyProjectCount: 0,
      gitlabView: 'todos'
    })

    render(
      <TaskPageGitLabTodoList
        model={{
          primaryRepo: undefined,
          eligibleRepos: [],
          ineligibleFolderGroups: [],
          gitlabEmptyState,
          gitlabTodos: [],
          gitlabTodosLoading: false,
          gitlabTodosError: null
        }}
      />
    )

    expect(screen.getByText('Select a project so we can authenticate to GitLab.')).toBeTruthy()
    expect(screen.queryByText('Folder projects have no task source')).toBeNull()
  })
})
