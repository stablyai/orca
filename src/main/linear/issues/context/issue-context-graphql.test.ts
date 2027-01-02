import { expect, it } from 'vitest'
import { mapIssue, type RawIssue } from './issue-context-graphql'

const issue = {
  id: 'issue-id',
  identifier: 'ENG-2',
  title: 'Verify parent links',
  url: 'https://linear.app/example/issue/ENG-2'
}

it.each<[RawIssue['parent'], string | null | undefined]>([
  [{ id: 'parent-issue-id' }, 'parent-issue-id'],
  [null, null],
  [undefined, undefined]
])('preserves the Linear issue parent field %j in agent reads', (parent, parentId) => {
  expect(mapIssue({ ...issue, parent }).parentId).toBe(parentId)
})
