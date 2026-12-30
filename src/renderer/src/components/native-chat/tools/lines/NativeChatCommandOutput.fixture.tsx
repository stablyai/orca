import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '#shared/native-chat/native-chat-types'
import { NativeChatToolLine } from './NativeChatToolLine'

const LINES = Array.from(
  { length: 90 },
  (_, index) =>
    ` ✓ src/shipping/rates.${index + 1}.test.ts (${(index % 9) + 4} tests) ${200 + index}ms`
)
const FAILED = [
  ...LINES,
  ' ❯ src/payment/retry.test.ts (12 tests | 1 failed) 1831ms',
  '   × retries a declined card once',
  '',
  ' Test Files  1 failed | 90 passed (91)'
]

function Command({
  command,
  output,
  ...ended
}: { command: string; output: string } & Pick<
  NativeChatToolCallBlock,
  'state' | 'exitCode' | 'durationMs'
>): React.JSX.Element {
  const block: NativeChatToolCallBlock = {
    type: 'tool-call',
    name: 'Bash',
    input: { command },
    ...ended
  }
  const result: NativeChatToolResultBlock = {
    type: 'tool-result',
    output,
    isError: ended.state === 'failed'
  }
  return <NativeChatToolLine block={block} result={result} hasDiffRow={false} />
}

function Commands(): React.JSX.Element {
  return (
    <div className="native-chat-appearance bg-chat-pane p-4">
      <Command
        command="pnpm typecheck --filter checkout"
        state="completed"
        exitCode={0}
        durationMs={9000}
        output="Done"
      />
      <Command
        command="pnpm test --filter checkout"
        state="failed"
        exitCode={1}
        durationMs={74_000}
        output={FAILED.join('\n')}
      />
      <Command
        command="pnpm test --filter shipping"
        state="running"
        output={LINES.join('\n').slice(-4000)}
      />
    </div>
  )
}

const openAll = (frame: HTMLElement): void => {
  for (const row of [...frame.querySelectorAll<HTMLElement>('[aria-expanded=false]')].slice(1)) {
    row.click()
  }
}

export const atRest = defineFixture({ width: 620, render: () => <Commands /> })
export const opened = defineFixture({ width: 620, render: () => <Commands />, interact: openAll })
export const openedNarrow = defineFixture({
  width: 360,
  render: () => <Commands />,
  interact: openAll
})
