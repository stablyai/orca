import { defineFixture } from '@/component-fixtures/component-fixture'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatTurnDiffs } from '#shared/native-chat/tools/native-chat-turn-diffs'
import { NativeChatTurnDiffRollup } from './NativeChatTurnDiffRollup'
import { NativeChatTurnHistoryScope } from './NativeChatTurnHistory'

function turn(id: string, prompt: string, before: string, after: string): NativeChatMessage[] {
  return [
    {
      id,
      role: 'user',
      source: 'transcript',
      timestamp: id === 'retry' ? 1780308000000 : 1780308600000,
      blocks: [{ type: 'text', text: prompt }]
    },
    {
      id: `${id}-patch`,
      role: 'assistant',
      source: 'transcript',
      timestamp: id === 'retry' ? 1780308060000 : 1780308660000,
      blocks: [
        {
          type: 'tool-call',
          name: 'Edit',
          state: 'completed',
          input: { file_path: 'src/client/retry.ts', old_string: before, new_string: after }
        },
        { type: 'tool-result', output: 'The file was updated successfully.' }
      ]
    }
  ]
}

const once = 'const attempts = 1'
const three = 'const attempts = 3'
const backoff = 'const attempts = 5\nconst delay = (n: number) => 200 * 2 ** n'
const messages = [
  ...turn('retry', 'Retry failed network requests.', once, three),
  ...turn('backoff', 'Allow five attempts with exponential backoff.', three, backoff)
]
const turnKeys = ['retry', 'retry', 'backoff', 'backoff']
const diffs = nativeChatTurnDiffs(messages, turnKeys)

function History() {
  return (
    <div className="native-chat-appearance h-[560px] bg-chat-canvas p-4">
      <NativeChatTurnHistoryScope
        visible
        transcriptKey="demo"
        rows={{ messages, turnKeys, liveTurnKey: undefined }}
        diffs={diffs}
        unsettled={undefined}
        loading={false}
        failed={false}
      >
        <NativeChatTurnDiffRollup diff={diffs.get('retry')!} turnKey="retry" />
      </NativeChatTurnHistoryScope>
    </div>
  )
}

async function compare(frame: HTMLElement) {
  const doc = frame.ownerDocument
  const enter = () =>
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  const waitFor = async (find: () => HTMLElement | null | undefined) => {
    const end = performance.now() + 5000
    while (performance.now() < end) {
      const found = find()
      if (found) {
        return found
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    throw new Error('Turn history control did not render')
  }
  frame.querySelector<HTMLButtonElement>('button[aria-label="Turn history"]')?.click()
  const selector = await waitFor(() =>
    doc.querySelector<HTMLElement>('[role="combobox"][aria-label="Compare with"]')
  )
  selector.dispatchEvent(enter())
  const choice = await waitFor(() =>
    [...doc.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.includes('five attempts')
    )
  )
  choice.dispatchEvent(enter())
  await waitFor(() => {
    const patches = [...doc.querySelectorAll<HTMLElement>('[data-native-chat-code-content]')]
    return patches.length >= 2 && patches.every((patch) => patch.offsetHeight > 16)
      ? patches[1]
      : null
  })
}

export const comparison = defineFixture({
  width: 1040,
  render: () => <History />,
  interact: compare
})
export const narrow = defineFixture({
  width: 430,
  render: () => <History />,
  interact: compare
})
