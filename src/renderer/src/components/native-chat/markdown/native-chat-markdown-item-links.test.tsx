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

it('shows a chat link outside any agent chat as its words', () => {
  const { container } = render(
    <NativeChatMarkdown
      content="Asked in [the PR chat](chat:7c9e6679-7425-40de-944b-e07fc1f90ae7)."
      variant="document"
    />
  )
  expect(container.textContent).toBe('Asked in the PR chat.')
  expect(container.querySelector('a')).toBeNull()
})

it("keeps react-markdown's node off the spans it draws", () => {
  const { container } = render(<NativeChatMarkdown content="Area $x^2$ here" variant="document" />)
  expect(container.querySelector('[data-math-source]')).not.toBeNull()
  expect(container.querySelector('[node]')).toBeNull()
})
