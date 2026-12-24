import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMessageList } from '../NativeChatMessageList'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'

const TALL = `Checkout runs these steps in order:

\`\`\`mermaid
flowchart TD
  A[Cart submitted] --> B{Items in stock?}
  B -->|no| C[Offer a backorder]
  B -->|yes| D[Reserve stock]
  C --> D
  D --> E{Coupon applied?}
  E -->|yes| F[Validate coupon]
  E -->|no| G[Calculate tax]
  F --> G
  G --> H[Quote shipping]
  H --> I{Payment authorized?}
  I -->|no| J[Ask for another card]
  J --> I
  I -->|yes| K[Create the order]
  K --> L[Send the receipt]
  L --> M[Notify the warehouse]
\`\`\`

Only the payment step can loop.`

const SHORT = `The refund path is shorter:

\`\`\`mermaid
flowchart LR
  A[Request] --> B{Within 30 days?}
  B -->|yes| C[Refund]
  B -->|no| D[Store credit]
\`\`\``

function message(index: number, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return {
    id: `mermaid-fold-${index}`,
    role,
    timestamp: 1_800_000_000_000 + index * 60_000,
    source: 'transcript',
    blocks: [{ type: 'text', text }]
  }
}

function Conversation(): React.JSX.Element {
  const session: NativeChatLiveSession = {
    agent: 'codex',
    sessionId: 'mermaid-fold',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages: [
      message(0, 'user', 'How does checkout work?'),
      message(1, 'assistant', TALL),
      message(2, 'user', 'And refunds?'),
      message(3, 'assistant', SHORT)
    ]
  }
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <div
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex h-[1000px] flex-col`}
      style={nativeChatAppearanceStyle({ theme })}
    >
      <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
    </div>
  )
}

/** Mermaid loads on demand, so the fold control appears only once the tall diagram is drawn. */
async function foldControl(frame: HTMLElement, open: boolean): Promise<HTMLButtonElement> {
  const deadline = performance.now() + 15_000
  while (performance.now() < deadline) {
    const control = frame.querySelector<HTMLButtonElement>(
      `button[aria-expanded="${open}"][aria-controls]`
    )
    if (control) {
      return control
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error(`The ${open ? 'expanded' : 'folded'} diagram never appeared`)
}

export const folded = defineFixture({
  width: 720,
  render: () => <Conversation />,
  interact: async (frame) => {
    await foldControl(frame, false)
  }
})

export const expanded = defineFixture({
  width: 720,
  render: () => <Conversation />,
  interact: async (frame) => {
    const control = await foldControl(frame, false)
    control.click()
    await foldControl(frame, true)
  }
})
