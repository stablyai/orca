// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatMarkdown } from './NativeChatMarkdown'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows an item link outside any agent chat as its words, without reading the agent lists', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { container } = render(
    <NativeChatMarkdown content="The fix, [Header copy](item:7), waits." variant="document" />
  )
  expect(container.textContent).toBe('The fix, Header copy, waits.')
  expect(container.querySelector('a')).toBeNull()
  // A list read fails here (no host), and says so once its promise settles.
  for (let turn = 0; turn < 20; turn++) {
    await Promise.resolve()
  }
  expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([])
})
