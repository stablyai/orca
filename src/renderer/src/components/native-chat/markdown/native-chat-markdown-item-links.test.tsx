// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatMarkdown } from './NativeChatMarkdown'

afterEach(cleanup)

it('shows an item link outside any agent chat as its words, with nothing to click', () => {
  const { container } = render(
    <NativeChatMarkdown content="The fix, [Header copy](item:7), waits." variant="document" />
  )
  expect(container.textContent).toBe('The fix, Header copy, waits.')
  expect(container.querySelector('a')).toBeNull()
})
