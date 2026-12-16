import { expect, it } from 'vitest'
import { buildJiraCreateSubmission } from './task-page-jira-create-fields'

it('sends the parent of a sub-task as an issue reference', () => {
  const parent = {
    key: 'parent',
    name: 'Parent',
    required: true,
    schema: { type: 'issuelink', system: 'parent' }
  }

  expect(buildJiraCreateSubmission([parent], { parent: ' PROJ-12 ' }).customFields).toEqual({
    parent: { key: 'PROJ-12' }
  })
})
