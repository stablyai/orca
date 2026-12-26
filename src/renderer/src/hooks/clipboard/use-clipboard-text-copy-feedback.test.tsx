// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useClipboardTextCopyFeedback } from './use-clipboard-text-copy-feedback'

afterEach(cleanup)

it('clears feedback when text changes away and back', async () => {
  const writeText = vi.fn(async () => true)
  const view = renderHook(
    ({ text }: { text: string }) => useClipboardTextCopyFeedback(text, { writeText }),
    { initialProps: { text: 'A' } }
  )

  await act(async () => view.result.current.copyText())
  expect(view.result.current).toMatchObject({ status: 'copied', feedbackId: 1 })

  view.rerender({ text: 'B' })
  expect(view.result.current).toMatchObject({ status: 'idle', feedbackId: undefined })

  view.rerender({ text: 'A' })
  expect(view.result.current).toMatchObject({ status: 'idle', feedbackId: undefined })
})
