import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatTurnDiffRollup } from './NativeChatTurnDiffRollup'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import {
  NativeChatDisclosureContext,
  useNativeChatDisclosures
} from '../../messages/disclosure/native-chat-disclosure-store'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { nativeChatTurnDiffs } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

const messages: NativeChatMessage[] = [
  {
    id: 'user',
    role: 'user',
    source: 'transcript',
    timestamp: 0,
    blocks: [{ type: 'text', text: 'Update the greeting and mark the feature ready.' }]
  },
  {
    id: 'edits',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        state: 'completed',
        input: { command: 'inspect sources' }
      },
      { type: 'tool-result', output: 'Source files inspected.' },
      {
        type: 'tool-call',
        name: 'Edit',
        state: 'completed',
        input: {
          file_path: '/Users/alice/orca/workspaces/orca/feature-x/src/components/greeting.ts',
          old_string: 'return "Hello"',
          new_string: 'return `Hello, ${name}`'
        }
      },
      { type: 'tool-result', output: 'The file was updated successfully.' },
      { type: 'tool-call', name: 'Diff', input: { path: 'src/components/status.ts' } },
      {
        type: 'tool-result',
        output: '@@ -1 +1 @@\n-export const ready = false\n+export const ready = true'
      }
    ]
  },
  {
    id: 'answer',
    role: 'assistant',
    source: 'transcript',
    timestamp: 2,
    blocks: [
      { type: 'text', text: 'The greeting now includes the name, and the feature is ready.' }
    ]
  }
]
const diff = nativeChatTurnDiffs(
  messages,
  messages.map(() => 'turn')
).get('turn')!

function fixtureButton(frame: HTMLElement, selector: string): HTMLButtonElement {
  const button = frame.querySelector<HTMLButtonElement>(selector)
  if (!button) {
    throw new Error(`The fixture button is missing: ${selector}`)
  }
  return button
}

async function openGreetingDiff(frame: HTMLElement): Promise<void> {
  fixtureButton(frame, 'button[aria-expanded][aria-label$="greeting.ts"]').click()
  const deadline = performance.now() + 5000
  while (!frame.querySelector('[data-native-chat-code-content]')) {
    if (performance.now() >= deadline) {
      throw new Error('The greeting.ts diff body never rendered')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function collapseCard(frame: HTMLElement): void {
  fixtureButton(frame, 'button[data-slot="collapsible-trigger"]').click()
}

function focusHide(frame: HTMLElement): void {
  frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  fixtureButton(frame, 'button[data-slot="tooltip-trigger"]').focus()
}

export const settled = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />
})
export const opened = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  interact: openGreetingDiff
})
export const hideShown = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  // Keyboard focus shows the Hide button, as card hover does, without a pointer in the headless shot.
  interact: focusHide
})
export const collapsed = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  interact: collapseCard
})
export const collapsedHideShown = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  interact: (frame) => {
    collapseCard(frame)
    focusHide(frame)
  }
})
export const narrow = defineFixture({
  width: 272,
  render: () => <NativeChatTurnDiffRollup diff={{ ...diff, truncated: true }} />,
  interact: collapseCard
})

const longListMessages = Array.from({ length: 23 }, (_, index): NativeChatMessage => ({
  id: `edit-${index}`,
  role: 'assistant',
  source: 'transcript',
  timestamp: index,
  blocks: [
    { type: 'tool-call', name: 'Diff', input: { path: `src/components/file-${index + 1}.ts` } },
    {
      type: 'tool-result',
      output: '@@ -1 +1 @@\n-export const ready = false\n+export const ready = true'
    }
  ]
}))
const longListDiff = nativeChatTurnDiffs(
  longListMessages,
  longListMessages.map(() => 'long-turn')
).get('long-turn')!

function LongList(): React.JSX.Element {
  const disclosures = useNativeChatDisclosures()
  return (
    <NativeChatDisclosureContext.Provider value={disclosures}>
      <NativeChatTurnDiffRollup diff={longListDiff} turnKey="long-turn" />
    </NativeChatDisclosureContext.Provider>
  )
}

export const longList = defineFixture({ width: 560, render: () => <LongList /> })

const session: NativeChatLiveSession = {
  messages,
  agent: 'claude',
  sessionId: 'fixture',
  status: 'ready',
  readPhase: 'ready',
  hasMore: false,
  loadingEarlier: false,
  olderHistoryGeneration: 0,
  loadEarlier: async () => 'applied'
}
function Transcript({ working = false }: { working?: boolean }) {
  return (
    <div className="flex h-[600px] flex-col">
      <NativeChatMessageList
        session={session}
        isWorking={working}
        expandSignal={false}
        settledTurns={working ? undefined : new Map([['user', { startedAt: 0, workedSeconds: 2 }]])}
      />
    </div>
  )
}
export const completedTranscript = defineFixture({ width: 560, render: () => <Transcript /> })
export const completedTranscriptOpened = defineFixture({
  width: 560,
  render: () => <Transcript />,
  interact: openGreetingDiff
})
export const liveTranscript = defineFixture({ width: 560, render: () => <Transcript working /> })
