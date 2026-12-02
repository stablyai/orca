import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NO_CREATE_WARNING,
  appendCreateWarning,
  appendCreateWarningNote,
  createWarningFields
} from '../../../../../../shared/worktree/creation/create-warning-details'
import type { CreateWarningToastBodyProps } from '@/components/sidebar/workspace-creation/create-warning/CreateWarningToastBody'
import { showWorktreeCreateWarningToast } from './worktree-create-warning-toast'

const warning = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { warning } }))

afterEach(() => vi.clearAllMocks())

const also = (current: string | undefined, next: string): string =>
  current ? `${current} Also ${next}` : next

const failedWithNote = createWarningFields(
  appendCreateWarningNote(
    appendCreateWarning(
      NO_CREATE_WARNING,
      'failed to create the startup terminal for /repo/wt: too many terminals',
      {
        kind: 'terminal_start_failed',
        terminal: 'startup',
        cause: { kind: 'terminal_host_cap' },
        detail: ''
      },
      also
    ),
    'Copied 2 of 3 include paths.',
    also
  )
)

type ToastOptions = {
  id: string
  duration: number
  description?: ReactElement<CreateWarningToastBodyProps>
}

function lastToast(): [string, ToastOptions] {
  const call = warning.mock.calls.at(-1)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the toast is only ever called with a title and these options.
  return call as unknown as [string, ToastOptions]
}

describe('showWorktreeCreateWarningToast', () => {
  it('shows a failed terminal for 15 s, then pins it in place by id once opened', () => {
    showWorktreeCreateWarningToast(failedWithNote, 'wt1')
    const [title, first] = lastToast()
    expect(title).toBe("Terminal didn't open")
    expect(first).toMatchObject({ id: 'workspace-create-warning:wt1', duration: 15_000 })
    expect(first.description?.props).toMatchObject({
      cause: 'This host has reached its terminal limit. Close a terminal, then try again.',
      extras: [{ text: 'Copied 2 of 3 include paths.' }],
      toggle: 'more',
      expanded: false
    })

    first.description?.props.onToggle()
    const [, opened] = lastToast()
    expect(warning).toHaveBeenCalledTimes(2)
    expect(opened).toMatchObject({ id: 'workspace-create-warning:wt1', duration: Infinity })
    expect(opened.description?.props.expanded).toBe(true)

    // Closing it keeps it pinned: the reader chose to look.
    opened.description?.props.onToggle()
    const [, closed] = lastToast()
    expect(closed).toMatchObject({ duration: Infinity })
    expect(closed.description?.props.expanded).toBe(false)
  })

  it('keeps the default text toast for legacy and notes-only warnings', () => {
    showWorktreeCreateWarningToast({ warning: 'Older host text.' }, 'wt1')
    expect(warning).toHaveBeenLastCalledWith('Older host text.')
    showWorktreeCreateWarningToast(
      createWarningFields(appendCreateWarningNote(NO_CREATE_WARNING, 'Copied.', also)),
      'wt1'
    )
    expect(warning).toHaveBeenLastCalledWith('Copied.')
    showWorktreeCreateWarningToast({}, 'wt1')
    expect(warning).toHaveBeenCalledTimes(2)
  })
})
