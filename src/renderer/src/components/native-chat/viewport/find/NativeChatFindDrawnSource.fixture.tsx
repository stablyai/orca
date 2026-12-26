import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatFindQueryContext } from './native-chat-find-query'

const REPLY = `The payment flow:

\`\`\`mermaid
flowchart LR
  A[Checkout page] --> B{Ledger check}
  B -->|ok| C[Ledger write]
\`\`\`

The mockup:

\`\`\`html
<!doctype html>
<html><head><title>Ledger</title></head>
<body><h3>Ledger mockup</h3></body></html>
\`\`\``

const finding = (query: string) =>
  defineFixture({
    width: 560,
    render: () => (
      <NativeChatFindQueryContext value={query}>
        <div className="native-chat-appearance bg-background p-4">
          <NativeChatMarkdown
            content={REPLY}
            variant="document"
            renderCodeBlock={NativeChatCodeBlock}
          />
        </div>
      </NativeChatFindQueryContext>
    ),
    interact: async (frame) => {
      ;[...frame.querySelectorAll<HTMLButtonElement>('[role="radio"]')].at(-1)?.click()
      await new Promise((resolve) => setTimeout(resolve, 1_500))
    }
  })

export const matchInSource = finding('ledger')
export const noMatch = finding('refund')
