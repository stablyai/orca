import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatMessage
} from '#shared/native-chat/native-chat-types'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatToolRun } from '../runs/NativeChatToolRun'
import { NativeChatBackgroundTaskRun } from './NativeChatBackgroundTaskRun'
import { NativeChatLoadedMessagesContext } from './native-chat-launch-call-context'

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

/** Provider-reported successes: the outcome sentence and log path show once opened. */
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

const RUNNING: NativeChatBackgroundTaskBlock = {
  type: 'background-task',
  taskId: 'bg-10',
  parentToolUseId: 'toolu_10',
  kind: 'command',
  label: 'Generate six sample pages with and without the option, two at a time',
  state: 'working',
  startedAt: Date.now() - 72_000
}

const LAUNCH_MESSAGES: NativeChatMessage[] = [
  {
    id: 'launch',
    role: 'assistant',
    timestamp: 0,
    source: 'transcript',
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        callId: 'toolu_10',
        input: {
          command: `cd ~/projects/example-app
for page in one two three; do
  example-cli render "$page" --option on --out "out/$page-on.html" &
  example-cli render "$page" --option off --out "out/$page-off.html" &
  wait
done`,
          description: RUNNING.label
        }
      }
    ]
  }
]

const running = (width: number, open: boolean) =>
  defineFixture({
    width,
    render: () => (
      <NativeChatLoadedMessagesContext value={LAUNCH_MESSAGES}>
        <div {...CHAT_FRAME}>
          <p className="text-sm text-chat-foreground-faint">Worked for 29s</p>
          <NativeChatBackgroundTaskRun block={RUNNING} />
          <p className="text-sm leading-relaxed text-chat-foreground">
            The comparison is running now. I will report when the six pages are done.
          </p>
        </div>
      </NativeChatLoadedMessagesContext>
    ),
    ...(open
      ? {
          interact: async (frame: HTMLElement) => {
            frame.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()
            await new Promise((resolve) => setTimeout(resolve, 400))
          }
        }
      : {})
  })

/** A command still running, between a turn's bar and its reply. */
export const runningCommand = running(725, false)
/** The same row opened on the command its launch call ran. */
export const runningCommandOpen = running(725, true)
export const runningCommandNarrow = running(300, true)

const STATES: NativeChatBackgroundTaskBlock[] = [
  { ...RUNNING, taskId: 'state-running', label: 'pnpm run build --mode staging' },
  handoff('state-done', 'pnpm run lint:styles && echo styles-ok'),
  handoff('state-failed', 'pnpm run lint:styles', { state: 'blocked' }),
  { ...REPORTED_FAILURE, taskId: 'state-exit', label: 'pnpm run test:styles' },
  handoff('state-stopped', 'pnpm run preview', { state: 'idle', summary: undefined }),
  handoff('state-lost', 'pnpm run watch', {
    state: 'unverifiable',
    summary: undefined,
    settledAt: undefined
  }),
  handoff('state-monitor', 'Watch the deploy', { kind: 'monitor' })
]

const states = (width: number) =>
  defineFixture({
    width,
    render: () => (
      <div {...CHAT_FRAME}>
        <NativeChatToolRun
          expandSignal={false}
          blocks={[
            {
              type: 'tool-call',
              name: 'Bash',
              callId: 'step',
              input: { command: 'git diff --stat' }
            },
            { type: 'tool-result', callId: 'step', output: '1 file changed', isError: false }
          ]}
        />
        {STATES.map((block) => (
          <NativeChatBackgroundTaskRun key={block.taskId} block={block} />
        ))}
      </div>
    )
  })

/** Every state under an ordinary command step, whose icon, text and height the command rows share. */
export const commandStates = states(640)
export const commandStatesNarrow = states(300)
