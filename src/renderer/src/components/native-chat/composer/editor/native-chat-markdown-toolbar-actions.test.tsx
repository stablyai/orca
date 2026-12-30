// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { readNativeChatDraftSnapshot } from '@/store/native-chat/drafts/native-chat-draft-views'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { applyMarkdownCommand } from './native-chat-markdown-toolbar-actions'
import { promptSkillRefs } from './native-chat-prompt-document'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'

afterEach(cleanup)

const noop = (): void => {}
const SCOPE = 'markdown-toolbar-pill'

it('keeps a picked skill and its path when formatting the line around it', () => {
  const inputRef = createRef<NativeChatComposerInput>()
  render(
    <NativeChatPromptEditor
      scopeKey={SCOPE}
      inputRef={inputRef}
      initialValue=""
      disabled={false}
      placeholder="Message"
      onChange={noop}
      onSelect={noop}
    />
  )
  const input = inputRef.current!
  act(() => input.insertSkill!(0, 0, '/review', '/skills/review/SKILL.md'))
  act(() => applyMarkdownCommand(input, 'bulletList'))
  act(() => input.setSelectionRange(2, input.value.length - 1))
  act(() => applyMarkdownCommand(input, 'bold'))

  expect(input.value).toBe('- **/review** ')
  expect(promptSkillRefs(readNativeChatDraftSnapshot(SCOPE, input.value)?.document)).toEqual([
    { name: 'review', path: '/skills/review/SKILL.md' }
  ])
})

it('deletes the row asked for when two rows hold the same skill name', () => {
  const inputRef = createRef<NativeChatComposerInput>()
  render(
    <NativeChatPromptEditor
      scopeKey="markdown-toolbar-rows"
      inputRef={inputRef}
      initialValue={'| h |\n| --- |\n| |\n| |'}
      disabled={false}
      placeholder="Message"
      onChange={noop}
      onSelect={noop}
    />
  )
  const input = inputRef.current!
  act(() => input.insertSkill!(20, 20, '/review', '/second/SKILL.md'))
  act(() => input.insertSkill!(16, 16, '/review', '/first/SKILL.md'))
  act(() => input.setSelectionRange(16, 16))
  act(() => applyMarkdownCommand(input, 'tableDeleteRow'))

  expect(
    promptSkillRefs(readNativeChatDraftSnapshot('markdown-toolbar-rows', input.value)?.document)
  ).toEqual([{ name: 'review', path: '/second/SKILL.md' }])
})

it('takes back an empty pair only in the composer that added it', () => {
  const editor = (scopeKey: string, initialValue: string) => {
    const inputRef = createRef<NativeChatComposerInput>()
    render(
      <NativeChatPromptEditor
        scopeKey={scopeKey}
        inputRef={inputRef}
        initialValue={initialValue}
        disabled={false}
        placeholder="Message"
        onChange={noop}
        onSelect={noop}
      />
    )
    return inputRef.current!
  }
  const first = editor('markdown-toolbar-first', 'ab')
  const second = editor('markdown-toolbar-second', 'a****b')
  act(() => first.setSelectionRange(1, 1))
  act(() => applyMarkdownCommand(first, 'bold'))
  expect(first.value).toBe('a****b')
  act(() => second.setSelectionRange(3, 3))
  act(() => applyMarkdownCommand(second, 'bold'))
  expect(second.value).toBe('a****b')
})

it('clears the formatting around a bot mention, which is a link in the text', () => {
  const inputRef = createRef<NativeChatComposerInput>()
  render(
    <NativeChatPromptEditor
      scopeKey="markdown-toolbar-mention"
      inputRef={inputRef}
      initialValue="**[Bot: Alice](bot:alice) hello**"
      disabled={false}
      placeholder="Message"
      onChange={noop}
      onSelect={noop}
    />
  )
  const input = inputRef.current!
  act(() => input.setSelectionRange(0, input.value.length))
  act(() => applyMarkdownCommand(input, 'clearFormatting'))

  expect(input.value).toBe('[Bot: Alice](bot:alice) hello')
})
