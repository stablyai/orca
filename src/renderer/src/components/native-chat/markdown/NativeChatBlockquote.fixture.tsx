import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const reply = `Send them something like this:

> Thanks for the keys! Reads work on our side now. A few fixes remain, in this order:
>
> 1. **Paging.** \`nextCursor\` is always \`null\`, so we never see past the first 50.
> 2. **Statuses** should be the uppercase words from the doc: \`IN_REVIEW\`, \`DECLINED\`.
>
> After that come the write calls. Tell me their exact names and I'll wire them up.

On the last paragraph: the doc names the paths differently, so ask for the exact names.`

const render = (): React.JSX.Element => (
  <div className="native-chat-appearance bg-background p-4 text-chat-foreground">
    <NativeChatMarkdown variant="document" content={reply} />
  </div>
)
// Focus reveals the hover-only copy button, as a pointer over the quote would.
const revealCopy = (frame: HTMLElement) =>
  frame.querySelector<HTMLButtonElement>('blockquote + div button')?.focus()

export const quote = defineFixture({ width: 560, render })
export const quoteCopyShown = defineFixture({ width: 560, render, interact: revealCopy })
