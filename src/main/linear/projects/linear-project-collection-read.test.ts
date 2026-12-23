import { expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ entries: new Array<ReturnType<typeof entry>>() }))
vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => state.entries,
  isAuthError: () => false
}))

import { getProject, listProjects } from './linear-project-queries'
import { listProjectIssues } from './linear-project-issue-queries'
import { listCustomViewIssues } from '../custom-views/linear-custom-view-queries'

const entry = (id: string, wait?: () => Promise<void>) => ({
  workspace: { id, organizationName: id },
  client: {
    client: {
      rawRequest: async (query: string) => {
        await wait?.()
        const issues = {
          nodes: [{ id: 'issue', dueDate: /\bdueDate\b/.test(query) ? '2026-03-08' : undefined }],
          pageInfo: { hasNextPage: false }
        }
        return {
          data: {
            project: { issues },
            customView: { modelName: 'Issue', issues },
            projects: {
              nodes: [{ id: `project-${id}`, name: id }],
              pageInfo: { hasNextPage: false }
            }
          }
        }
      }
    }
  }
})

it('rejects a padded all-workspaces selector for a single project', async () => {
  state.entries = [entry('alpha'), entry('beta')]
  await expect(getProject('project', ' all ')).rejects.toThrow()
})

it('preserves the date-only deadline through project and custom view reads', async () => {
  state.entries = [entry('alpha')]
  const project = await listProjectIssues('project', 20, 'alpha')
  const view = await listCustomViewIssues('view', 20, 'alpha')
  expect(project.items[0]?.dueDate).toBe('2026-03-08')
  expect(view.items[0]?.dueDate).toBe('2026-03-08')
})

it('keeps a pending default-workspace read separate after the selected workspace changes', async () => {
  const started = Promise.withResolvers<void>()
  const finishFirst = Promise.withResolvers<void>()
  state.entries = [
    entry('alpha', async () => {
      started.resolve()
      await finishFirst.promise
    })
  ]
  const first = listProjects(undefined, 20)
  await started.promise
  state.entries = [entry('beta')]
  const second = listProjects(undefined, 20)
  finishFirst.resolve()
  const [oldSelection, newSelection] = await Promise.all([first, second])
  expect(oldSelection.items.map((project) => project.workspaceId)).toEqual(['alpha'])
  expect(newSelection.items.map((project) => project.workspaceId)).toEqual(['beta'])
})
