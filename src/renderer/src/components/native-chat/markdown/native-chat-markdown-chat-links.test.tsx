// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const owner = { target: { kind: 'local' as const }, sessionId: 'reader-chat', worktreeId: 'w' }

afterEach(cleanup)

it('links only a whole chat link, with its target on hover, and shows any other as its words', () => {
  const chat = 'orca://chat/11111111-2222-4333-8444-555555555555'
  const worker = 'orca://dispatch/ctx_0123456789ab?host=Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmE'
  const content = `[one](${chat}) [two](${worker}) [three](${chat}?host=x) [four](orca://chat/../x) [six][Six] <span data-orca-chat-link="${chat}/run">five</span>\n\n[six]: ${chat}`
  const inChat = render(
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <NativeChatMarkdown content={content} variant="document" />
    </NativeChatVisualOwnerContext.Provider>
  ).container
  expect(inChat.textContent).toBe('one two three four six five')
  expect(
    [...inChat.querySelectorAll('a')].map((link) => [link.textContent, link.title, link.href])
  ).toEqual([
    ['one', chat, ''],
    ['two', worker, ''],
    ['six', chat, '']
  ])
  cleanup()
  const outside = render(<NativeChatMarkdown content={content} variant="document" />).container
  expect(outside.textContent).toBe('one two three four six five')
  // Only the link that names its host can open without a chat around it.
  expect([...outside.querySelectorAll('a')].map((link) => link.title)).toEqual([worker])
})
