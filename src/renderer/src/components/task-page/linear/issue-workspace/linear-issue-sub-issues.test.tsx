// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { linearCreateSubIssue } from '@/runtime/linear/runtime-linear-issue-client'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import { LinearIssueSubIssues } from './linear-issue-sub-issues'

vi.mock('@/runtime/linear/runtime-linear-issue-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  linearCreateSubIssue: vi.fn()
}))

afterEach(cleanup)

const issue: LinearIssue = {
  id: 'parent',
  identifier: 'ENG-1',
  title: 'Parent',
  url: '',
  state: { name: 'Todo', type: 'unstarted', color: '#e2e2e2' },
  team: { id: 'team', name: 'Engineering', key: 'ENG' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: '2026-01-01T00:00:00.000Z'
}

it('creates once when Enter is pressed twice during a slow create', async () => {
  let failCreate: () => void = () => {}
  vi.mocked(linearCreateSubIssue).mockImplementation(
    () =>
      new Promise((resolve) => {
        failCreate = () => resolve({ ok: false, error: 'slow create done' })
      })
  )
  render(<LinearIssueSubIssues issue={issue} onOpenIssue={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add sub-issues' }))
  const input = screen.getByPlaceholderText('Sub-issue title')
  fireEvent.change(input, { target: { value: 'Write docs' } })

  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  expect(linearCreateSubIssue).toHaveBeenCalledTimes(1)

  await act(async () => failCreate())
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  expect(linearCreateSubIssue).toHaveBeenCalledTimes(2)
})
