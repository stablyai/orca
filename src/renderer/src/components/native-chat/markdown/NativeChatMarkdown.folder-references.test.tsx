// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatLinkPeekProvider } from '../links/previews/native-chat-link-peek-context'
import { NativeChatMarkdown } from './NativeChatMarkdown'

afterEach(cleanup)

// A bot chats in a folder: only a reference that names its repo can be linked, never a guessed one.
it('links owner/repo#n in a folder chat and leaves a bare #n as text', () => {
  const { container } = render(
    <NativeChatLinkPeekProvider
      fileLinkContext={{ worktreeId: 'folder:bot-home', runtimeEnvironmentId: null }}
    >
      <NativeChatMarkdown content="Ready as acme/app#3927, after #3758." variant="document" />
    </NativeChatLinkPeekProvider>
  )
  expect(Array.from(container.querySelectorAll('a'), (a) => a.getAttribute('href'))).toEqual([
    'https://github.com/acme/app/issues/3927'
  ])
  expect(container.textContent).toContain('after #3758.')
})
