// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useGitHubImageEvents } from './use-github-image-uploads'

function pasteEvent(text: string): ClipboardEvent {
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File(['png'], 'image.png', { type: 'image/png' }))
  if (text) {
    clipboardData.setData('text/plain', text)
  }
  return new ClipboardEvent('paste', { clipboardData })
}

it('leaves an Excel-style image-plus-text paste to the text and still takes a bare image', () => {
  const receive = vi.fn(() => true)
  const { result } = renderHook(() =>
    useGitHubImageEvents(
      { current: null },
      receive,
      () => undefined,
      () => true
    )
  )

  expect(result.current.paste(pasteEvent('Q1\t42'))).toBe(false)
  expect(receive).not.toHaveBeenCalled()

  expect(result.current.paste(pasteEvent(''))).toBe(true)
  expect(receive).toHaveBeenCalledWith([expect.objectContaining({ name: 'image.png' })])
})
