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

it('rebases the sibling base when a save leaves the sibling server fields untouched', () => {
  const { result } = renderHook(() => useMatterIssueDraft(issue))
  expect(result.current.fieldsBaseRev).toBe(3)
  expect(result.current.statusBaseRev).toBe(3)
  expect(result.current.contentBaseRev).toBe(2)

  // Own fields save with unchanged status: both fields and status rebase to rev 4.
  act(() => result.current.reconcileFields({ ...issue, rev: 4, contentRev: 3 }))
  expect(result.current.fieldsBaseRev).toBe(4)
  expect(result.current.statusBaseRev).toBe(4)
  // contentRev is independent and stays on the revision its draft came from.
  expect(result.current.contentBaseRev).toBe(2)

  // Own status save with unchanged fields: status and fields rebase to rev 5.
  act(() => result.current.reconcileStatus({ ...issue, rev: 5, status: 'in_progress' }))
  expect(result.current.statusBaseRev).toBe(5)
  expect(result.current.fieldsBaseRev).toBe(5)
  expect(result.current.contentBaseRev).toBe(2)

  // Own content save advances only contentRev; fields/status bases stay put.
  act(() => result.current.reconcileContent({ ...issue, contentRev: 4 }))
  expect(result.current.contentBaseRev).toBe(4)
  expect(result.current.fieldsBaseRev).toBe(5)
  expect(result.current.statusBaseRev).toBe(5)
})

it('does not rebase the sibling when the server response shows a teammate changed it', () => {
  const { result } = renderHook(() => useMatterIssueDraft(issue))
  // Teammate changed status while our fields save landed: status base stays at 3 so a stale status
  // draft conflicts instead of overwriting.
  act(() => result.current.reconcileFields({ ...issue, rev: 4, status: 'in_review' }))
  expect(result.current.fieldsBaseRev).toBe(4)
  expect(result.current.statusBaseRev).toBe(3)

  // Fresh editor: teammate changed title while our status save landed -> fields base stays.
  const second = renderHook(() => useMatterIssueDraft({ ...issue, rev: 5 }))
  act(() => second.result.current.reconcileStatus({ ...issue, rev: 6, title: 'Their title' }))
  expect(second.result.current.statusBaseRev).toBe(6)
  expect(second.result.current.fieldsBaseRev).toBe(5)
})
