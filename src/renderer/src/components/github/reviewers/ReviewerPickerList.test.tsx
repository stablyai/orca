// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import { ReviewerPickerList } from './ReviewerPickerList'
import { handleReviewerPickerKeyDown } from './reviewer-picker-keyboard'
import { useReviewerPickerRows } from './use-reviewer-picker-rows'

const users: GitHubAssignableUser[] = ['alice', 'bob', 'carol'].map((login) => ({
  login,
  name: null,
  avatarUrl: ''
}))
const selectedReviewerLogins = new Set<string>()
const noUsers: GitHubAssignableUser[] = []

function Picker({
  candidates = users,
  seedUsers = noUsers,
  loading = false,
  error = null
}: {
  candidates?: GitHubAssignableUser[]
  seedUsers?: GitHubAssignableUser[]
  loading?: boolean
  error?: string | null
}): React.JSX.Element {
  const rows = useReviewerPickerRows({
    author: null,
    metadataUsers: candidates,
    reviewerSeedUsers: seedUsers,
    selectedReviewerLogins,
    reviewerInput: '',
    backfillSeedNames: false
  })
  return (
    <>
      <input
        aria-label="Reviewer"
        onKeyDown={(event) =>
          handleReviewerPickerKeyDown(event, rows, {
            onSelect: () => {},
            onSubmitInput: () => {},
            onClose: () => {}
          })
        }
      />
      <ReviewerPickerList
        rows={rows}
        copy={{
          loading: 'Loading',
          suggestions: 'Suggestions',
          everyoneElse: 'Everyone else',
          noMatches: 'No matching reviewers',
          openDetails: 'Open details'
        }}
        loading={loading}
        error={error}
        hasReviewerMetadata
        selectedReviewerLogins={selectedReviewerLogins}
        renderRow={(reviewer, { active, index }) => (
          <button
            type="button"
            data-active-reviewer={active || undefined}
            onMouseEnter={() => rows.setActiveReviewerIndex(index)}
          >
            {reviewer.login}
          </button>
        )}
      />
    </>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('reveals the highlighted reviewer when wrapping in either direction without moving focus', () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  render(<Picker />)
  const input = screen.getByRole('textbox', { name: 'Reviewer' })
  input.focus()

  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(input)
  expect(scroll.mock.contexts).toEqual([
    screen.getByRole('button', { name: 'carol' }),
    screen.getByRole('button', { name: 'alice' })
  ])
  expect(scroll.mock.calls).toEqual([[{ block: 'nearest' }], [{ block: 'nearest' }]])

  fireEvent.mouseEnter(screen.getByRole('button', { name: 'bob' }))
  expect(scroll).toHaveBeenCalledTimes(2)
})

it('reveals a keyboard-highlighted reviewer when loading finishes', () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  const { rerender } = render(<Picker candidates={noUsers} seedUsers={users} loading />)
  const input = screen.getByRole('textbox', { name: 'Reviewer' })
  input.focus()

  fireEvent.keyDown(input, { key: 'ArrowUp' })
  expect(screen.queryByRole('button', { name: 'carol' })).toBeNull()
  expect(scroll).not.toHaveBeenCalled()

  rerender(<Picker candidates={noUsers} seedUsers={users} error="Could not load reviewers" />)
  expect(scroll.mock.contexts).toEqual([screen.getByRole('button', { name: 'carol' })])
  expect(scroll.mock.calls).toEqual([[{ block: 'nearest' }]])
  expect(document.activeElement).toBe(input)
})

it.each([null, 'Could not load reviewers'])('does not scroll with no rows (%s)', (error) => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
  render(<Picker candidates={[]} error={error} />)
  const input = screen.getByRole('textbox', { name: 'Reviewer' })
  input.focus()

  fireEvent.keyDown(input, { key: 'ArrowUp' })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(input)
  expect(scroll).not.toHaveBeenCalled()
})
