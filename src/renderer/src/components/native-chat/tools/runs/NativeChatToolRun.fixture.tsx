import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatToolRun } from './NativeChatToolRun'

const bash = (id: string, input: Record<string, string>): NativeChatBlock[] => [
  { type: 'tool-call', name: 'Bash', callId: id, state: 'completed', input },
  { type: 'tool-result', callId: id, output: 'ok' }
]

/** Settled lone commands: described, chained without a description, and short and plain. */
export const loneCommandHeaders = defineFixture({
  width: 560,
  render: () => (
    <div className="flex flex-col gap-2 bg-background p-4">
      <NativeChatToolRun
        expandSignal={false}
        blocks={bash('call-1', {
          command: 'example-cli add --all && example-cli commit -m "update" && example-cli push',
          description: 'Commit and push changes'
        })}
      />
      <NativeChatToolRun
        expandSignal={false}
        blocks={bash('call-2', {
          command: 'example-cli items list --owner example-user --json | jq ".[].id"'
        })}
      />
      <NativeChatToolRun expandSignal={false} blocks={bash('call-3', { command: 'git status' })} />
    </div>
  )
})
