import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatTurnDiffRollup } from './NativeChatTurnDiffRollup'
import { NativeChatMessageList } from '../../NativeChatMessageList'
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
export const settled = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />
})
export const opened = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label^="Show diff"]')?.click()
  }
})
export const hideShown = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  // Keyboard focus shows the Hide button, as card hover does, without a pointer in the headless shot.
  interact: (frame) => {
    frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    frame.querySelector<HTMLButtonElement>('button[aria-label="Hide"]')?.focus()
  }
})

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
  interact: async (frame) => {
    const toggle = frame.querySelector<HTMLButtonElement>(
      'button[aria-label^="Show diff:"][aria-label$="greeting.ts"]'
    )
    if (!toggle) {
      throw new Error('The greeting.ts diff toggle is missing')
    }
    toggle.click()
    const deadline = performance.now() + 3000
    while (toggle.getAttribute('aria-expanded') !== 'true') {
      if (performance.now() > deadline) {
        throw new Error('The greeting.ts diff never expanded')
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
})
export const liveTranscript = defineFixture({ width: 560, render: () => <Transcript working /> })
const manyFilesMessages: NativeChatMessage[] = [
  {
    id: 'many-edits',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: Array.from({ length: 24 }, (_, index) => [
      {
        type: 'tool-call' as const,
        name: 'Edit',
        state: 'completed' as const,
        input: {
          file_path: `/Users/alice/orca/workspaces/orca/feature-x/src/components/panel-${index + 1}.ts`,
          old_string: 'return "Hello"',
          new_string: 'return `Hello, ${name}`'
        }
      },
      { type: 'tool-result' as const, output: 'The file was updated successfully.' }
    ]).flat()
  }
]
const manyFilesDiff = nativeChatTurnDiffs(manyFilesMessages, ['turn']).get('turn')!
export const manyFiles = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={manyFilesDiff} />
})
export const manyFilesCollapsed = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={manyFilesDiff} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
  }
})
