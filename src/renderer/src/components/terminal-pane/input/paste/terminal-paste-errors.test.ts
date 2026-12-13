import { describe, expect, it } from 'vitest'

import { formatClipboardImagePasteError } from './terminal-paste-errors'

describe('formatClipboardImagePasteError', () => {
  it("shows the failure reason without Electron's IPC wrapper", () => {
    const wrapped = new Error(
      "Error invoking remote method 'clipboard:saveImageAsTempFile': Error: ENOSPC: no space left on device"
    )

    expect(formatClipboardImagePasteError(wrapped)).toBe(
      'Image paste failed: ENOSPC: no space left on device'
    )
  })

  it('keeps every line of a multi-line wrapped failure', () => {
    const wrapped = new Error(
      "Error invoking remote method 'clipboard:saveImageAsTempFile': Error: Could not save the clipboard image\nEACCES: permission denied\nCheck the temp folder permissions"
    )

    expect(formatClipboardImagePasteError(wrapped)).toBe(
      'Image paste failed: Could not save the clipboard image\nEACCES: permission denied\nCheck the temp folder permissions'
    )
  })
})
