import { expect, it, vi } from 'vitest'
import { IssueUpdate } from '../../../shared/rpc-contract/linear/linear-params'
import type { LinearIssueUpdate } from '../../../shared/work-items/issue-mutation-types'
import { updateIssue } from './linear-issue-mutations'

const linear = vi.hoisted(() => ({ labels: ['bug'] }))

vi.mock('../accounts/linear-account-client', () => ({
  getClients: async () => [
    {
      workspace: { id: 'workspace-1' },
      client: {
        updateIssue: async (
          _id: string,
          { labelIds, addedLabelIds: added, removedLabelIds: removed }: LinearIssueUpdate
        ) => {
          if (labelIds && (added || removed)) {
            throw new Error('labelIds cannot be combined with addedLabelIds or removedLabelIds')
          }
          const kept = linear.labels.filter((id) => !removed?.includes(id))
          linear.labels = labelIds ?? [...kept, ...(added ?? [])]
          return { success: true }
        }
      }
    }
  ],
  isAuthError: () => false
}))

it('changes only the ticked label, so labels a teammate changed meanwhile stay changed', async () => {
  const save = async (updates: LinearIssueUpdate): Promise<string[]> => {
    const request = IssueUpdate.parse({ id: 'issue-1', updates })
    expect(await updateIssue(request.id, request.updates)).toEqual({ ok: true })
    return linear.labels
  }

  linear.labels = ['bug', 'urgent']
  expect(await save({ labelIds: ['bug', 'frontend'], addedLabelIds: ['frontend'] })).toEqual([
    'bug',
    'urgent',
    'frontend'
  ])
  linear.labels = ['urgent', 'frontend']
  expect(await save({ labelIds: ['bug'], removedLabelIds: ['frontend'] })).toEqual(['urgent'])
  expect(await save({ labelIds: ['bug'] })).toEqual(['bug'])
})
