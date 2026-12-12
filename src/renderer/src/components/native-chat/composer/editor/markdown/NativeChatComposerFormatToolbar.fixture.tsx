import { useRef } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../../shared/orca-profiles/constants'
import type { NativeChatComposerInput } from '../native-chat-composer-input'
import { NativeChatPromptEditor } from '../NativeChatPromptEditor'
import { NativeChatComposerFormatToolbar } from './NativeChatComposerFormatToolbar'

// Dev-only: the formatting bar over a draft that uses every format it writes.
const DRAFT = [
  '## Release notes',
  'Ship **bold** fixes, _careful_ wording, ~~no~~ regressions and `pnpm test`.',
  'See [the checklist](https://example.com/checklist) first.',
  '- one',
  '1. two',
  '> quoted',
  '```ts',
  'const done = true',
  '```'
].join('\n')

function Composer(): React.JSX.Element {
  const inputRef = useRef<NativeChatComposerInput>(null)
  return (
    <div className="native-chat-appearance p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
        <NativeChatComposerFormatToolbar inputRef={inputRef} disabled={false} />
        <NativeChatPromptEditor
          inputRef={inputRef}
          initialValue={DRAFT}
          disabled={false}
          placeholder="Ask anything, @ or /"
          onChange={() => {}}
          onSelect={() => {}}
          className="min-h-14 w-full bg-transparent px-2 py-1 text-sm text-chat-foreground-strong outline-none"
        />
      </div>
    </div>
  )
}

export const draft = defineFixture({ width: 560, render: () => <Composer /> })

export const narrow = defineFixture({ width: 320, render: () => <Composer /> })

/** With the Markdown setting off the bar is gone and the draft is plain text. */
export const markdownOff = defineFixture({
  width: 560,
  store: {
    settings: { ...getDefaultSettings('/home/fixture'), nativeChatComposerMarkdown: false }
  },
  render: () => <Composer />
})
