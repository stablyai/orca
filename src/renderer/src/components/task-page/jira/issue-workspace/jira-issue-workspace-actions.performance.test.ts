// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { jiraIssue } from '../../../__mocks__/jira-issue-workspace-edit-fixture'
import { useJiraIssueWorkspaceActions } from './jira-issue-workspace-actions'

// STA-34815: #81568 scanned the full label lists on every addition and removal.
it('merges concurrent Jira labels without repeated membership scans', () => {
  const before = Array.from({ length: 100 }, (_, i) => `tag-${i}`)
  const displayed = jiraIssue('Refund', { labels: [...before, 'peer'] })
  let update: unknown
  const { result } = renderHook(() =>
    useJiraIssueWorkspaceActions({
      displayed,
      titleDraft: '',
      labelsSource: before.join(', '),
      labelsDraft: ' tag-1, New, new, , New ',
      setTitleDraft: () => {},
      sendTitle: async () => true,
      setLabelsSource: () => {},
      setLabelsDraft: () => {},
      mutateIssue: async (_, changes) => {
        update = changes
        return { ok: true }
      }
    })
  )

  const includes = Array.prototype.includes
  let scans = 0
  try {
    Array.prototype.includes = function (value, fromIndex) {
      if (typeof value === 'string' && value.startsWith('tag-')) {
        scans++
      }
      return includes.call(this, value, fromIndex)
    }
    result.current.handleSaveLabels()
  } finally {
    Array.prototype.includes = includes
  }
  expect(scans).toBe(0)
  expect(update).toEqual({
    labels: ['tag-1', 'peer', 'New', 'new'],
    labelOperations: { add: ['New', 'new'], remove: before.filter((label) => label !== 'tag-1') }
  })
})
