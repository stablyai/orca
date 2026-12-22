import { expect, it, vi } from 'vitest'
import { groupRowsByField } from '../../../shared/github/projects/project-group-sort'

const { gh } = vi.hoisted(() => ({ gh: vi.fn() }))
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: gh }))
vi.mock('./project-host-execution', () => ({
  projectGhExecOptions: () => ({}),
  projectHostAuthenticationError: async () => null
}))

import { fetchAllItems } from './project-view-items'

const milestoneField = { id: 'F_milestone', name: 'Milestone', dataType: 'MILESTONE' }

it('groups project rows by the milestone GitHub returns', async () => {
  gh.mockImplementation(async (args: string[]) => {
    // Like GitHub, answer with only the type name when the query does not select the value.
    const selected = args.some((arg) => arg.includes('... on ProjectV2ItemFieldMilestoneValue'))
    const nodes = ['v2', null, 'v1'].map((title, index) => ({
      id: `item-${index + 1}`,
      type: 'ISSUE',
      content: { number: index + 1, title: `Issue ${index + 1}` },
      fieldValues: {
        pageInfo: { hasNextPage: false },
        nodes: title
          ? [
              {
                __typename: 'ProjectV2ItemFieldMilestoneValue',
                ...(selected ? { field: milestoneField, milestone: { title } } : {})
              }
            ]
          : []
      }
    }))
    const items = { totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes }
    return {
      stdout: JSON.stringify({ data: { organization: { projectV2: { items } } } }),
      stderr: ''
    }
  })

  const result = await fetchAllItems({
    owner: 'acme',
    ownerType: 'organization',
    projectNumber: 1,
    query: ''
  })
  const groups = groupRowsByField(
    { kind: 'field', ...milestoneField },
    result.ok ? result.rows : []
  )
  expect(groups.map((group) => [group.label, group.rows.map((row) => row.id)])).toEqual([
    ['v1', ['item-3']],
    ['v2', ['item-1']],
    ['No Milestone', ['item-2']]
  ])
})
