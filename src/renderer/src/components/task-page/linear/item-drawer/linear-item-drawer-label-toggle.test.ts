// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { LinearIssue } from '#shared/linear/issue-types'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { useLinearIssueEditController } from './linear-item-drawer-edit-controller'
import { initLinearIssueEditState } from './linear-item-drawer-types'

vi.mock('@/runtime/linear/runtime-linear-issue-client', () => ({ linearUpdateIssue: vi.fn() }))

const issue: LinearIssue = {
  id: 'issue-1',
  identifier: 'ENG-1',
  title: 'Refund',
  url: 'https://linear.app/acme/issue/ENG-1',
  state: { name: 'Todo', type: 'unstarted', color: '#888888' },
  team: { id: '', name: 'Engineering', key: 'ENG' },
  labels: ['backend'],
  labelIds: ['backend'],
  priority: 0,
  updatedAt: '2026-01-01T00:00:00.000Z'
}

it('names the one label it adds or removes, so a label a teammate added stays', async () => {
  vi.mocked(linearUpdateIssue).mockResolvedValue({ ok: true })
  const { result } = renderHook(() =>
    useLinearIssueEditController({ issue, editState: initLinearIssueEditState(issue) })
  )

  await act(async () => result.current.handleLabelToggle('frontend'))
  await act(async () => result.current.handleLabelToggle('backend'))

  expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, , updates]) => updates)).toEqual([
    { labelIds: ['backend', 'frontend'], addedLabelIds: ['frontend'] },
    { labelIds: [], removedLabelIds: ['backend'] }
  ])
})

it('saves every label picked while one is saving, and keeps a refused one out of the next list', async () => {
  vi.mocked(linearUpdateIssue).mockReset()
  const replies: ((reply: { ok: true } | { ok: false; error: string }) => void)[] = []
  vi.mocked(linearUpdateIssue).mockImplementation(
    () => new Promise((resolve) => replies.push(resolve))
  )
  const { result } = renderHook(() =>
    useLinearIssueEditController({ issue, editState: initLinearIssueEditState(issue) })
  )

  await act(async () => result.current.handleLabelToggle('frontend'))
  await act(async () => result.current.handleLabelToggle('urgent'))
  await act(async () => result.current.handleLabelToggle('backend'))
  expect(result.current.localLabelIds).toEqual(['frontend', 'urgent'])
  await act(async () => replies[0]({ ok: false, error: 'refused' }))
  expect(result.current.localLabelIds).toEqual(['urgent'])
  await act(async () => replies[1]({ ok: true }))
  await act(async () => replies[2]({ ok: true }))

  expect(vi.mocked(linearUpdateIssue).mock.calls.map(([, , updates]) => updates)).toEqual([
    { labelIds: ['backend', 'frontend'], addedLabelIds: ['frontend'] },
    { labelIds: ['backend', 'urgent'], addedLabelIds: ['urgent'] },
    { labelIds: ['urgent'], removedLabelIds: ['backend'] }
  ])
})
