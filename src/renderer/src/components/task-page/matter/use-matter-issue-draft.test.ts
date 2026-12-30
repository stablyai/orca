// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { MatterIssue } from '#shared/matter/matter-types'
import { useMatterIssueDraft } from './use-matter-issue-draft'

const issue: MatterIssue = {
  id: 'ISS-1',
  workspaceId: 'ws-1',
  projectId: 'PRJ-1',
  title: 'Original title',
  status: 'todo',
  state: 'open',
  issueType: 'task',
  priority: 'p2',
  areas: ['area/backend'],
  labels: ['bug'],
  assignees: ['u1'],
  md: 'original body',
  rev: 3,
  contentRev: 2,
  url: 'http://matter.local:3211/?issue=ISS-1',
  createdAt: 1,
  updatedAt: 2
}

it('reconciles only the saved section so unsaved drafts in other sections survive', () => {
  const { result } = renderHook(() => useMatterIssueDraft(issue))
  act(() => {
    result.current.setTitle('Edited title')
    result.current.setMd('unsaved body edit')
    result.current.setStatus('in_progress')
  })
  const saved: MatterIssue = { ...issue, rev: 4 }
  act(() => result.current.reconcileFields(saved))
  expect(result.current.title).toBe('Original title')
  expect(result.current.md).toBe('unsaved body edit')
  expect(result.current.status).toBe('in_progress')

  const savedStatus: MatterIssue = { ...issue, rev: 5, status: 'in_progress' }
  act(() => result.current.reconcileStatus(savedStatus))
  expect(result.current.md).toBe('unsaved body edit')
  expect(result.current.title).toBe('Original title')

  const savedContent: MatterIssue = { ...issue, contentRev: 3, md: 'server body' }
  act(() => result.current.reconcileContent(savedContent))
  expect(result.current.md).toBe('server body')
})

it('keeps a separate base revision per section so another section save cannot advance it', () => {
  const { result } = renderHook(() => useMatterIssueDraft(issue))
  expect(result.current.fieldsBaseRev).toBe(3)
  expect(result.current.statusBaseRev).toBe(3)
  expect(result.current.contentBaseRev).toBe(2)

  // Saving fields advances only the fields base rev; content stays on the revision its draft came from.
  act(() => result.current.reconcileFields({ ...issue, rev: 4, contentRev: 3 }))
  expect(result.current.fieldsBaseRev).toBe(4)
  expect(result.current.statusBaseRev).toBe(3)
  expect(result.current.contentBaseRev).toBe(2)

  // Saving content advances only contentRev; fields base stays as opened.
  act(() => result.current.reconcileContent({ ...issue, contentRev: 4 }))
  expect(result.current.contentBaseRev).toBe(4)
  expect(result.current.fieldsBaseRev).toBe(4)
  expect(result.current.statusBaseRev).toBe(3)

  // Saving status advances the status base only.
  act(() => result.current.reconcileStatus({ ...issue, rev: 5 }))
  expect(result.current.statusBaseRev).toBe(5)
})
