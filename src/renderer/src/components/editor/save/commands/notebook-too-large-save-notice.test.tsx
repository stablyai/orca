// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it } from 'vitest'
import { Toaster } from '../../../ui/sonner'
import { notebookTooLargeToSaveMessage } from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { notifyIfNotebookTooLargeToSave } from './notebook-too-large-save-notice'

afterEach(() => {
  act(() => toast.dismiss())
  cleanup()
})

it('announces a refused save politely without taking focus from the editor', async () => {
  render(
    <>
      <textarea aria-label="Notebook source" />
      <Toaster closeButton />
    </>
  )
  const editor = screen.getByRole('textbox', { name: 'Notebook source' })
  editor.focus()

  act(() => {
    notifyIfNotebookTooLargeToSave(
      new Error(
        `Error invoking remote method 'fs:writeFile': Error: ${notebookTooLargeToSaveMessage(148_163_789)}`
      ),
      'train.ipynb'
    )
  })

  const title = await screen.findByText('Not saved: 141.3 MB is over 128 MB')
  expect(screen.getByText('Your edits are kept. Clear outputs, then save.')).toBeTruthy()
  // Screen readers hear it from a polite live region; nothing interrupts as an alert.
  const region = title.closest('[aria-live]')
  expect(region?.getAttribute('aria-live')).toBe('polite')
  expect(document.querySelector('[role="alert"], [aria-live="assertive"]')).toBeNull()
  // Typing continues where it was; the toast is reachable by keyboard and can be dismissed.
  expect(document.activeElement).toBe(editor)
  expect(title.closest('[data-sonner-toast]')?.getAttribute('tabindex')).toBe('0')
  expect(screen.getByRole('button', { name: /close/i })).toBeTruthy()
})
