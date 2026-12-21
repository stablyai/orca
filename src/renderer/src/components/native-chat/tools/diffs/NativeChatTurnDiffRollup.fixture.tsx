import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatTurnDiffRollup } from './NativeChatTurnDiffRollup'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { nativeChatTurnDiffs } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTurnDiffFile } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'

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
const manyFileMessages: NativeChatMessage[] = Array.from({ length: 23 }, (_, index) => ({
  id: `file-edit-${index}`,
  role: 'assistant',
  source: 'transcript',
  timestamp: index,
  blocks: [
    {
      type: 'tool-call',
      name: 'Edit',
      state: 'completed',
      input: {
        file_path: `src/features/feature-${index}.ts`,
        old_string: 'export const ready = false',
        new_string: 'export const ready = true'
      }
    },
    { type: 'tool-result', output: 'The file was updated successfully.' }
  ]
}))
const manyFileDiff = nativeChatTurnDiffs(
  manyFileMessages,
  manyFileMessages.map(() => 'many-files')
).get('many-files')!
export const manyFiles = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={manyFileDiff} />
})
export const manyFilesOpened = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={manyFileDiff} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
  }
})
export const settled = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />
})
export const opened = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
  }
})
async function openGreetingDiff(frame: HTMLElement): Promise<void> {
  const summary = Array.from(
    frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
  ).find((button) => button.textContent?.includes('changed files'))
  if (!summary) {
    throw new Error('The changed files summary is missing')
  }
  summary.click()
  const deadline = performance.now() + 3000
  const findToggle = () =>
    frame.querySelector<HTMLButtonElement>(
      'button[aria-label^="Show diff:"][aria-label$="greeting.ts"]'
    )
  let toggle = findToggle()
  while (!toggle) {
    if (performance.now() > deadline) {
      throw new Error('The greeting.ts diff toggle is missing')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    toggle = findToggle()
  }
  toggle.click()
  while (toggle.getAttribute('aria-expanded') !== 'true') {
    if (performance.now() > deadline) {
      throw new Error('The greeting.ts diff never expanded')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
export const fileOpened = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={diff} />,
  interact: openGreetingDiff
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

const [greeting] = diff.files
export const singleFile = defineFixture({
  width: 560,
  render: () => (
    <NativeChatTurnDiffRollup
      diff={{
        turnKey: 'single',
        files: [greeting],
        added: greeting.added,
        removed: greeting.removed,
        truncated: false
      }}
    />
  )
})

function mockFile(
  path: string,
  added: number,
  removed: number,
  deleted = false
): NativeChatTurnDiffFile {
  return { ...greeting, path, added, removed, deleted }
}
const manyFileEntries = [
  mockFile('mobile/src/home/more/MobileHomeMoreTabSettingsSectionHeader.tsx', 134, 0),
  mockFile('src/legacy/OldHomeTabs.tsx', 0, 58, true),
  mockFile('mobile/src/i18n/locales/en.json', 4, 0),
  ...Array.from({ length: 21 }, (_, index) =>
    mockFile(`mobile/src/home/tabs/HomeTab${index + 1}.tsx`, 12 + index, index % 3)
  )
]
const manyDiff = {
  turnKey: 'many',
  files: manyFileEntries,
  added: manyFileEntries.reduce((sum, file) => sum + file.added, 0),
  removed: manyFileEntries.reduce((sum, file) => sum + file.removed, 0),
  truncated: false
}
export const twentyFourFiles = defineFixture({
  width: 560,
  render: () => <NativeChatTurnDiffRollup diff={manyDiff} />
})
export const twentyFourFilesNarrow = defineFixture({
  width: 320,
  render: () => <NativeChatTurnDiffRollup diff={manyDiff} />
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
  interact: openGreetingDiff
})
export const liveTranscript = defineFixture({ width: 560, render: () => <Transcript working /> })
