import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
} from '../../../../shared/clipboard/clipboard-text'

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: {
    success: toastSuccess,
    error: toastError
  }
}))

import { copySkillClipboardText } from './skill-clipboard'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copySkillClipboardText', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('shows the success toast and returns true when the clipboard write succeeds', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await expect(
      copySkillClipboardText({
        text: '/Users/dev/.claude/skills/my-skill/SKILL.md',
        successMessage: 'Path copied',
        failureMessage: "Couldn't copy the path."
      })
    ).resolves.toBe(true)

    expect(writeClipboardText).toHaveBeenCalledWith('/Users/dev/.claude/skills/my-skill/SKILL.md')
    expect(toastSuccess).toHaveBeenCalledWith('Path copied')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('explains a too-large clipboard write through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    await expect(
      copySkillClipboardText({
        text: 'https://orca.example/share/skill',
        successMessage: 'Share link copied',
        failureMessage: 'Failed to copy link'
      })
    ).resolves.toBe(false)

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Failed to copy link', {
      description: 'The text is too large to copy.'
    })
  })

  it('keeps unvetted IPC and native clipboard failure text out of the toast', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('xclip exited with 1'))

    await expect(
      copySkillClipboardText({
        text: '/Users/dev/.claude/skills/my-skill/SKILL.md',
        successMessage: 'Path copied',
        failureMessage: "Couldn't copy the path."
      })
    ).resolves.toBe(false)

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", { description: undefined })
  })
})
