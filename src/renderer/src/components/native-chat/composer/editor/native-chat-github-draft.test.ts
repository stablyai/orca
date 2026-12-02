import { expect, it } from 'vitest'
import {
  openingPromptContent,
  promptLeafString,
  promptTextContent
} from './native-chat-prompt-document-text'

it('restores explicit references through text and document drafts without converting fenced examples', () => {
  const text =
    'Fix [Issue #7](https://github.com/acme/app/issues/7)\n```md\n[PR #8](https://github.com/acme/app/pull/8)\n```'
  const document = promptTextContent(text)
  expect(document.content?.[0].content?.[1]).toEqual({
    type: 'nativeChatGitHubReference',
    attrs: {
      token: '[Issue #7](https://github.com/acme/app/issues/7)',
      url: 'https://github.com/acme/app/issues/7'
    }
  })
  expect(document.content?.[2].content).toEqual([
    { type: 'text', text: '[PR #8](https://github.com/acme/app/pull/8)' }
  ])
  const restored = openingPromptContent(JSON.parse(JSON.stringify(document)), text)
  expect(
    restored.content
      ?.map((block) =>
        block.content?.map((node) => promptLeafString(node.type, node.attrs, node.text)).join('')
      )
      .join('\n')
  ).toBe(text)
  expect(restored.content?.[2].content).toEqual([
    { type: 'text', text: '[PR #8](https://github.com/acme/app/pull/8)' }
  ])
})

it('uses the surrounding draft when reconstructing an inserted range', () => {
  const token = '[Issue #7](https://github.com/acme/app/issues/7)'
  const draft = `Fix ${token}, then show \`${token}\`.`
  const code = draft.lastIndexOf(token)
  expect(promptTextContent(draft, code, code + token.length).content?.[0].content).toEqual([
    { type: 'text', text: token }
  ])
  expect(promptTextContent(draft, 4, 4 + token.length).content?.[0].content).toEqual([
    {
      type: 'nativeChatGitHubReference',
      attrs: { token, url: 'https://github.com/acme/app/issues/7' }
    }
  ])
})
