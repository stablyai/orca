import { useRef, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { NativeChatPromptEditor } from '../editor/NativeChatPromptEditor'
import { NativeChatKeptSuggestions } from './NativeChatKeptSuggestions'
import { keepNativeChatSuggestion } from './native-chat-kept-suggestions'

const TEXTS = [
  'Run the tests again',
  'Split the settings migration into its own commit and update the changelog',
  'Open a draft pull request'
]

// A handled id never returns, so every setup seeds new ones.
let seeded = 0

function Composer({ scopeKey, draft }: { scopeKey: string; draft: string }): React.JSX.Element {
  const inputRef = useRef<NativeChatComposerInput>(null)
  const [value, setValue] = useState(draft)
  return (
    <div className="native-chat-appearance p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
        <NativeChatKeptSuggestions
          scopeKey={scopeKey}
          shownInBox={undefined}
          inputRef={inputRef}
          isComposing={() => false}
        />
        <NativeChatPromptEditor
          inputRef={inputRef}
          initialValue={value}
          disabled={false}
          placeholder="Message Claude"
          onChange={(input) => setValue(input.value)}
          onSelect={() => {}}
          className="min-h-12 w-full bg-transparent px-2 py-1 text-sm text-chat-foreground-strong outline-none"
        />
      </div>
    </div>
  )
}

function scene(width: number, count: number, interact?: (frame: HTMLElement) => void) {
  const scopeKey = `fixture:kept-suggestions:${width}:${count}:${interact ? 'inserted' : ''}`
  return defineFixture({
    width,
    setup: () => {
      TEXTS.slice(0, count).forEach((text) =>
        keepNativeChatSuggestion(scopeKey, { id: `${(seeded += 1)}`, text })
      )
    },
    render: () => (
      <Composer scopeKey={scopeKey} draft="Yes, use the staging database for the import" />
    ),
    ...(interact ? { interact } : {})
  })
}

/** One kept suggestion while the user writes about something else. */
export const one = scene(720, 1)
export const three720 = scene(720, 3)
export const three390 = scene(390, 3)
export const three320 = scene(320, 3)

/** Pressing one adds it on its own line and it leaves the row. */
export const inserted = scene(720, 3, (frame) => {
  frame.querySelector<HTMLButtonElement>('button[aria-label^="Insert suggestion"]')?.click()
})
