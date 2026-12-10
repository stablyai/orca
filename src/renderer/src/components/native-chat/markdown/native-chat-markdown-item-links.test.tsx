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

it("keeps react-markdown's node off the spans it draws", () => {
  const { container } = render(<NativeChatMarkdown content="Area $x^2$ here" variant="document" />)
  expect(container.querySelector('[data-math-source]')).not.toBeNull()
  expect(container.querySelector('[node]')).toBeNull()
})

it('does not wrap an inline-code URL inside an item link with a web anchor', () => {
  const { container } = render(
    <NativeChatMarkdown
      content="Check [`https://example.com`](item:3) and `https://example.org`."
      variant="document"
    />
  )
  const anchors = Array.from(container.querySelectorAll('a'))
  expect(anchors.map((anchor) => anchor.getAttribute('href'))).toEqual(['https://example.org'])
  expect(Array.from(container.querySelectorAll('code')).map((code) => code.textContent)).toEqual([
    'https://example.com',
    'https://example.org'
  ])
})
