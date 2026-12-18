import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatBackgroundTaskRun } from './NativeChatBackgroundTaskRun'

/** The chat root's type and colours, so rows read as they do in a transcript. */
const CHAT_FRAME = {
  className: 'native-chat-appearance flex flex-col gap-2 bg-chat-canvas p-4',
  style: nativeChatAppearanceStyle({})
}

const STDOUT = `{ "id": "item-001", "status": "ok", "owner": { "name": "example-user" },
  "note": "synthetic fixture output for layout only" },
{ "id": "item-002", "status": "ok", "owner": { "name": "example-user" } }
]`

const FAILED_COMMAND =
  'cd /home/example/projects/app/mobile && CI=1 pnpm start --dev-client --port 8082 > /tmp/example-metro.log 2>&1'

/** A provider-reported task: its only outcome is the provider's sentence. */
const REPORTED_FAILURE: NativeChatBackgroundTaskBlock = {
  type: 'background-task',
  taskId: 'bg-7',
  parentToolUseId: 'toolu_7',
  kind: 'command',
  label: FAILED_COMMAND,
  state: 'blocked',
  startedAt: 0,
  settledAt: 0,
  summary: `Background command "${FAILED_COMMAND}" failed with exit code 1`,
  outputFile: '/tmp/example-tasks/bg-7.output'
}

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

/** agy command rows (done, failed) and a provider-reported failure that names its exit code. */
export const agyCommandRows = defineFixture({
  width: 640,
  render: () => (
    <div {...CHAT_FRAME}>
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
      <NativeChatBackgroundTaskRun block={REPORTED_FAILURE} />
    </div>
  )
})

/** The same done row opened on its output. */
export const agyCommandExpanded = defineFixture({
  width: 640,
  render: () => (
    <div {...CHAT_FRAME}>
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

/** The reported failure opened: the full command and where its log lives. */
export const reportedFailureExpanded = defineFixture({
  width: 640,
  render: () => (
    <div {...CHAT_FRAME}>
      <NativeChatBackgroundTaskRun block={REPORTED_FAILURE} />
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

const PUSH_COMMAND =
  'example-cli add -A && example-cli commit -m "update" && example-cli push -u origin example-branch'
const MULTILINE_PUSH_COMMAND = `example-cli add -A && example-cli commit -m "$(cat <<'MSG'
update the example
MSG
)" && example-cli push`

const reportedSuccess = (
  id: string,
  label: string,
  command: string
): NativeChatBackgroundTaskBlock => ({
  type: 'background-task',
  taskId: id,
  parentToolUseId: `toolu_${id}`,
  kind: 'command',
  label,
  state: 'done',
  startedAt: 0,
  settledAt: 14_000,
  summary: `Background command "${command}" completed (exit code 0)`,
  outputFile: `/tmp/example-tasks/${id}.output`
})

/** Provider-reported successes: the outcome sentence and log path stay behind the chevron. */
export const reportedSuccessRows = defineFixture({
  width: 640,
  render: () => (
    <div {...CHAT_FRAME}>
      <NativeChatBackgroundTaskRun
        block={reportedSuccess('bg-8', 'Commit and push changes', PUSH_COMMAND)}
      />
      <NativeChatBackgroundTaskRun
        block={reportedSuccess('bg-9', 'Commit and push changes', MULTILINE_PUSH_COMMAND)}
      />
    </div>
  )
})
