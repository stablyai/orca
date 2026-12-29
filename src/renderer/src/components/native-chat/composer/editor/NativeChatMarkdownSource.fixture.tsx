import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { NativeChatComposerToolbar } from '../controls/NativeChatComposerToolbar'
import { nativeChatMarkdownControls } from './native-chat-markdown-controls'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'

const NESTED_LISTS = [
  '- aaa',
  '- bbb',
  '    - ccc',
  '- ddd',
  '1. ddd',
  '2. 222',
  '    1. 333',
  '    2. ddd',
  '        1. dddd',
  '----'
].join('\n')

function Composer({ initialValue }: { initialValue: string }): React.JSX.Element {
  const inputRef = useRef<NativeChatComposerInput>(null)
  return (
    <div className="native-chat-appearance p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
        <NativeChatPromptEditor
          inputRef={inputRef}
          initialValue={initialValue}
          disabled={false}
          placeholder="Ask anything"
          onChange={() => {}}
          onSelect={() => {}}
          className="min-h-12 w-full overflow-y-auto scrollbar-sleek bg-transparent px-2 py-1 text-sm text-chat-foreground-strong outline-none"
        />
        <NativeChatComposerToolbar
          left={nativeChatMarkdownControls(inputRef, false)}
          right={[]}
          primary={null}
        />
      </div>
    </div>
  )
}

const TABLE_QUOTE_LINK = [
  '## Release notes',
  'See [the docs](https://example.com) and https://example.org',
  '> Quoted line',
  '- [x] done',
  '- [ ] open',
  '',
  '| Column 1 | Column 2 |',
  '| --- | --- |',
  '| one | two |'
].join('\n')

/** Nested lists, numbered items and a rule render as the composer's markdown preview. */
export const nestedLists = defineFixture({
  width: 420,
  render: () => <Composer initialValue={NESTED_LISTS} />
})

const openFormatting = async (frame: HTMLElement): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 200))
  frame
    .querySelector<HTMLButtonElement>('button[aria-label="More formatting"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 200))
}

/** A row too narrow for the lists: they lead the formatting menu, and there is one "…". */
export const foldedGroups = defineFixture({
  width: 330,
  render: () => (
    <div className="pt-[560px]">
      <Composer initialValue="" />
    </div>
  ),
  interact: openFormatting
})

/** A heading, links, a quote, tasks and a table, in the narrowest composer width. */
export const tableQuoteLink = defineFixture({
  width: 320,
  render: () => <Composer initialValue={TABLE_QUOTE_LINK} />
})
