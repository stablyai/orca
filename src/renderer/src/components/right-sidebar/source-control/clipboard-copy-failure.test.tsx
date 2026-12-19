// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

import { PullPolicyRemoteActionNotice } from './commit/pull-policy-error-notice'
import { SourceControlEntryContextMenu } from './listing/entry-context-menu'
import { DiffCommentsInlineList } from './notes/diff-comments-list'

const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  vi.stubGlobal('api', { ui: { writeClipboardText } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const tooLarge = new Error(
  `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
)

const comment: DiffComment = {
  id: 'note-1',
  worktreeId: 'wt-1',
  filePath: 'src/app.ts',
  lineNumber: 4,
  body: 'Add test',
  createdAt: 1,
  side: 'modified'
}

describe('source control clipboard copy failures', () => {
  it('toasts instead of showing Copied when a pull policy command copy fails', async () => {
    writeClipboardText.mockRejectedValueOnce(tooLarge)
    render(
      <TooltipProvider>
        <PullPolicyRemoteActionNotice id="notice" />
      </TooltipProvider>
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy merge pull policy command' }))
    })

    expect(writeClipboardText).toHaveBeenCalledWith('git config pull.rebase false')
    expect(toastError).toHaveBeenCalledWith('Failed to copy command', {
      description: 'The text is too large to copy.'
    })
  })

  it('keeps the pull policy copy success path intact', async () => {
    writeClipboardText.mockResolvedValueOnce(undefined)
    render(
      <TooltipProvider>
        <PullPolicyRemoteActionNotice id="notice" />
      </TooltipProvider>
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy merge pull policy command' }))
    })

    expect(writeClipboardText).toHaveBeenCalledWith('git config pull.rebase false')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('toasts when copying a source control entry path fails', async () => {
    writeClipboardText.mockRejectedValueOnce(new Error('clipboard unavailable'))
    render(
      <SourceControlEntryContextMenu
        currentWorktreeId="wt-1"
        absolutePath="/repo/src/app.ts"
        relativePath="src/app.ts"
        hasWorkingTreeFile
        onView={vi.fn()}
        onRevealInExplorer={vi.fn()}
      >
        <button type="button">entry</button>
      </SourceControlEntryContextMenu>
    )
    fireEvent.contextMenu(screen.getByRole('button', { name: 'entry' }))

    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Path' }))
    })

    expect(writeClipboardText).toHaveBeenCalledWith('/repo/src/app.ts')
    expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", {
      description: undefined
    })

    writeClipboardText.mockRejectedValueOnce(new Error('clipboard unavailable'))
    fireEvent.contextMenu(screen.getByRole('button', { name: 'entry' }))
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy Relative Path' }))
    })
    expect(writeClipboardText).toHaveBeenCalledWith('src/app.ts')
    expect(toastError).toHaveBeenCalledTimes(2)
  })

  it('toasts when copying an inline diff note fails and keeps the success feedback', async () => {
    writeClipboardText.mockRejectedValueOnce(new Error('clipboard unavailable'))
    render(
      <DiffCommentsInlineList
        comments={[comment]}
        worktreeId="wt-1"
        onDelete={vi.fn()}
        onClearFile={vi.fn()}
        onOpen={vi.fn()}
      />
    )

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy note on line 4' }))
    })

    expect(writeClipboardText).toHaveBeenCalledWith(
      'File: src/app.ts\nLine: 4\nUser comment: "Add test"'
    )
    expect(toastError).toHaveBeenCalledWith('Failed to copy note', { description: undefined })
  })
})
