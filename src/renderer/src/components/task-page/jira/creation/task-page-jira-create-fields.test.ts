import { describe, expect, it } from 'vitest'
import type { JiraCreateField } from '#shared/jira/jira-types'
import {
  buildJiraCreateSubmission,
  hasValidJiraCreateFieldValue,
  keepOfferedJiraChoices,
  serializeJiraMultiSelectValues
} from './task-page-jira-create-fields'

const componentsField: JiraCreateField = {
  key: 'components',
  name: 'Components',
  required: true,
  schema: { type: 'array', items: 'component' },
  allowedValues: [
    { id: '10001', name: 'API, Backend' },
    { id: '10002', name: 'Web' }
  ]
}

const labelsField: JiraCreateField = {
  key: 'labels',
  name: 'Labels',
  required: true,
  schema: { type: 'array', items: 'string' }
}

describe('Jira create multi-choice fields', () => {
  it('submits canonical option IDs and keeps comma-containing option names intact', () => {
    const serialized = serializeJiraMultiSelectValues(['10001', '10002', '10001'])
    expect(buildJiraCreateSubmission([componentsField], { components: serialized })).toEqual({
      customFields: { components: [{ id: '10001' }, { id: '10002' }] },
      userFieldKeys: undefined
    })

    expect(buildJiraCreateSubmission([componentsField], { components: 'API, Backend' })).toEqual({
      customFields: { components: [{ id: '10001' }] },
      userFieldKeys: undefined
    })
  })

  it('rejects invalid multi-choice text and empty comma-only values', () => {
    expect(hasValidJiraCreateFieldValue(componentsField, 'Unknown, Missing')).toBe(false)
    expect(
      buildJiraCreateSubmission([componentsField], { components: 'Unknown, Missing' })
    ).toEqual({ customFields: undefined, userFieldKeys: undefined })
    expect(hasValidJiraCreateFieldValue(labelsField, ' , ')).toBe(false)
    expect(buildJiraCreateSubmission([labelsField], { labels: 'api, backend' })).toEqual({
      customFields: { labels: ['api', 'backend'] },
      userFieldKeys: undefined
    })
  })

  it('retains only valid multi-choice IDs when project or issue type fields change', () => {
    const nextProjectComponents: JiraCreateField = {
      ...componentsField,
      allowedValues: [
        { id: '10001', name: 'API, Backend' },
        { id: '20003', name: 'Mobile' }
      ]
    }
    expect(
      keepOfferedJiraChoices([nextProjectComponents], {
        components: JSON.stringify(['10001', '10002'])
      })
    ).toEqual({ components: JSON.stringify(['10001']) })

    expect(
      keepOfferedJiraChoices([nextProjectComponents], {
        components: JSON.stringify(['10002'])
      })
    ).toEqual({})
  })
})
