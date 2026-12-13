import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatBackgroundTaskRun } from './NativeChatBackgroundTaskRun'

const STDOUT = `{ "id": "item-001", "status": "ok", "owner": { "name": "example-user" },
  "note": "synthetic fixture output for layout only" },
{ "id": "item-002", "status": "ok", "owner": { "name": "example-user" } }
]`

// ACP handoff tasks are keyed by their call id; that is what marks the report as stdout.
const handoff = (
  id: string,
  label: string,
  fields: Partial<NativeChatBackgroundTaskBlock> = {}
): NativeChatBackgroundTaskBlock => ({
  type: 'background-task',
  taskId: id,
  parentToolUseId: id,
  kind: 'command',
  label,
  state: 'done',
  startedAt: 0,
  settledAt: 34_000,
  summary: STDOUT,
  ...fields
})

/** agy command rows: done and collapsed, failed with its last line, and a provider sentence kept inline. */
export const agyCommandRows = defineFixture({
  width: 640,
  render: () => (
    <div className="bg-background p-4">
      <NativeChatBackgroundTaskRun
        block={handoff('call-1', 'example-cli items list --owner example-user --limit 20 --json', {
          settledAt: 45_000
        })}
      />
      <NativeChatBackgroundTaskRun
        block={handoff('call-2', 'example-cli users show example-user', {
          state: 'blocked',
          summary: undefined,
          error: 'Fetching user…\nerror: user_not_found (example-user)'
        })}
      />
      <NativeChatBackgroundTaskRun
        block={{
          type: 'background-task',
          taskId: 'bg-7',
          parentToolUseId: 'toolu_7',
          kind: 'command',
          label: 'Run the unit tests',
          state: 'done',
          summary: 'Background command "Run the unit tests" completed (exit code 0)'
        }}
      />
    </div>
  )
})

/** The same done row opened on its output. */
export const agyCommandExpanded = defineFixture({
  width: 640,
  render: () => (
    <div className="bg-background p-4">
      <NativeChatBackgroundTaskRun
        block={handoff('call-3', 'example-cli items list --limit 30 | grep -i status')}
      />
    </div>
  ),
  interact: async (frame) => {
    const toggle = frame.querySelector('button[aria-expanded]')
    if (toggle instanceof HTMLButtonElement) {
      toggle.click()
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
