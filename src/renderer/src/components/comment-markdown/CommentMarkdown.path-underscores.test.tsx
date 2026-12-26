// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'

import { nativeChatFindText } from '../../../../shared/native-chat/find/native-chat-find-text'
import CommentMarkdown from './CommentMarkdown'

afterEach(cleanup)

function texts(container: HTMLElement, selector: string): (string | null)[] {
  return Array.from(container.querySelectorAll(selector), (element) => element.textContent)
}

it('keeps a path through a __folder__ whole and linked in chat, and bold as on GitHub in a PR', () => {
  const content = 'Open src/__tests__/x.ts:42, a __bold__ word and _Pull Request_/_Merge Request_.'

  const chat = render(
    <CommentMarkdown
      content={content}
      math
      unknownHtmlAsText
      singleTildeStrikethrough={false}
      fileLinkExists={(link) => link.pathText === 'src/__tests__/x.ts'}
    />
  ).container
  expect(texts(chat, 'a')).toEqual(['src/__tests__/x.ts:42'])
  expect(texts(chat, 'strong')).toEqual(['bold'])
  expect(texts(chat, 'em')).toEqual(['Pull Request', 'Merge Request'])
  expect(nativeChatFindText(content, false)).toContain('Open src/__tests__/x.ts:42, a ')

  const pullRequest = render(
    <CommentMarkdown content={content} githubRepo={{ owner: 'acme', repo: 'app' }} />
  ).container
  expect(texts(pullRequest, 'strong')).toEqual(['tests', 'bold'])
})
