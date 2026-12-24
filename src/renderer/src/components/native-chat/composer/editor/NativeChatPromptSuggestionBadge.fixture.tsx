import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { insertNativeChatPromptSuggestion } from './native-chat-prompt-suggestion-accept'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { NativeChatPromptSuggestionBadge } from './NativeChatPromptSuggestionBadge'

const SHORT = 'Run the tests again'
const WRAPPED = 'Split the settings migration into its own commit and update the changelog'
const OVERFLOWING =
  'Now split the settings migration into its own commit and add a note to the changelog about the renamed option'

function Composer({ suggestion }: { suggestion: string }): React.JSX.Element {
  const inputRef = useRef<NativeChatComposerInput>(null)
  return (
    <div className="native-chat-appearance p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
        <div className="group/suggestion relative">
          <NativeChatPromptEditor
            inputRef={inputRef}
            initialValue=""
            disabled={false}
            placeholder={suggestion}
            onChange={() => {}}
            onSelect={() => {}}
            className="min-h-12 w-full overflow-y-auto scrollbar-sleek bg-transparent px-2 py-1 text-sm text-chat-foreground-strong outline-none"
          />
          <NativeChatPromptSuggestionBadge
            suggestion={suggestion}
            direction="auto"
            onAccept={() => insertNativeChatPromptSuggestion(suggestion, inputRef.current)}
          />
        </div>
        <div className="flex items-center gap-2 px-2 pt-1 text-xs text-muted-foreground">
          <span>Composer actions</span>
        </div>
      </div>
    </div>
  )
}

/** The Tab key sits right after a one-line suggestion. */
export const short = defineFixture({
  width: 520,
  render: () => <Composer suggestion={SHORT} />
})

/** A two-line wrapped suggestion puts the key at the end of its last line. */
export const wrapped = defineFixture({
  width: 420,
  render: () => <Composer suggestion={WRAPPED} />
})

/** A 3+ line suggestion clips inside the editor instead of overlapping the action row. */
export const overflowing = defineFixture({
  width: 420,
  render: () => <Composer suggestion={OVERFLOWING} />
})

/** Clicking the key puts the suggestion in the draft, and the key goes with the placeholder. */
export const accepted = defineFixture({
  width: 520,
  render: () => <Composer suggestion={SHORT} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Accept suggestion"]')?.click()
  }
})
