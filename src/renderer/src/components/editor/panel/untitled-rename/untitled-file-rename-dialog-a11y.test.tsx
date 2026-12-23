// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { UntitledFileRenameDialog } from './UntitledFileRenameDialog'

afterEach(cleanup)

describe('untitled file rename dialog field names', () => {
  it('associates the visible Name and Folder labels with their fields', () => {
    render(
      <UntitledFileRenameDialog
        open
        currentName="notes.md"
        worktreePath="/repo"
        onClose={() => {}}
        onConfirm={() => {}}
      />
    )

    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Folder' })).toBeTruthy()
  })
})
