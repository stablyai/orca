import { afterEach, expect, it, vi } from 'vitest'
import { printRemovalHookWarnings } from './worktree-archive-hook-choice'

afterEach(() => {
  vi.restoreAllMocks()
})

it('preserves unrelated host removal warnings when archive hooks are skipped, while suppressing the redundant legacy skip warning', () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})

  const forgottenWarning =
    'Project repo-1 is no longer tracked, so /tmp/wt was forgotten without deleting the directory or its Git worktree registration.'
  printRemovalHookWarnings(
    { warning: forgottenWarning },
    { decision: 'skip', reason: 'not-approved', ran: false },
    false
  )
  expect(err.mock.calls.map(([line]) => line)).toEqual([
    "warning: The archive hook did not run: this version of the repository's orca.yaml script hasn't been approved in Orca. Pass --archive run to run it.",
    `warning: ${forgottenWarning}`
  ])

  err.mockClear()
  printRemovalHookWarnings(
    { warning: forgottenWarning },
    { decision: 'skip', reason: 'requested', ran: false },
    false
  )
  expect(err.mock.calls.map(([line]) => line)).toEqual([`warning: ${forgottenWarning}`])

  err.mockClear()
  printRemovalHookWarnings(
    { warning: 'orca.yaml archive hook skipped for /tmp/wt; pass --run-hooks to run it.' },
    { decision: 'skip', reason: 'not-approved', ran: false },
    false
  )
  expect(err.mock.calls.map(([line]) => line)).toEqual([
    "warning: The archive hook did not run: this version of the repository's orca.yaml script hasn't been approved in Orca. Pass --archive run to run it."
  ])
})
