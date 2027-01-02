import { describe, expect, it } from 'vitest'
import type { JiraCreateField } from '#shared/jira/jira-types'
import {
  buildJiraCreateSubmission,
  getSelectedJiraCreateOptions,
  hasValidJiraCreateFieldValue,
  keepOfferedJiraChoices
} from './task-page-jira-create-fields'

const componentsField: JiraCreateField = {
  key: 'components',
  name: 'Components',
  required: true,
  schema: { type: 'array', items: 'component' },
  allowedValues: [
    { id: '10001', name: 'API, Core' },
    { id: '10002', name: 'Backend' }
  ]
}

const labelsField: JiraCreateField = {
  key: 'labels',
  name: 'Labels',
  required: true,
  schema: { type: 'array', items: 'string' }
}

describe('Jira array create fields', () => {
  it('reads a JSON key list once for validation, retention, and canonical payloads', () => {
    const draft = JSON.stringify(['10001', '10001', '10002'])

    expect(getSelectedJiraCreateOptions(componentsField, draft).map((item) => item.id)).toEqual([
      '10001',
      '10002'
    ])
    expect(hasValidJiraCreateFieldValue(componentsField, draft)).toBe(true)
    expect(buildJiraCreateSubmission([componentsField], { components: draft })).toEqual({
      customFields: {
        components: [{ id: '10001' }, { id: '10002' }]
      }
    })
  })

  it('rejects non-JSON drafts and drops removed keys when options change', () => {
    expect(hasValidJiraCreateFieldValue(componentsField, 'API, Core')).toBe(false)
    expect(hasValidJiraCreateFieldValue(componentsField, JSON.stringify(['99999']))).toBe(false)
    expect(
      keepOfferedJiraChoices([componentsField], {
        components: JSON.stringify(['10001', '99999'])
      })
    ).toEqual({
      components: JSON.stringify(['10001'])
    })
  })

  it('keeps free-text array fields comma-separated', () => {
    expect(hasValidJiraCreateFieldValue(labelsField, 'backend, urgent')).toBe(true)
    expect(buildJiraCreateSubmission([labelsField], { labels: 'backend, urgent' })).toEqual({
      customFields: {
        labels: ['backend', 'urgent']
      }
    })
  })
})
