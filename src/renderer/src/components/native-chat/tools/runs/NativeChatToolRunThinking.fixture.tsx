import { useEffect, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatRunThinkingContext } from '../../conversation/slots/use-native-chat-shown-live-line'
import { NativeChatToolRun } from './NativeChatToolRun'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window needs declaration merging.
  interface Window {
    /** Shows or hides the quiet run's " · Thinking". */
    __setRunThinking?: (thinking: boolean) => void
  }
}

const command = 'pnpm test src/renderer/src/components/native-chat --maxWorkers=2'
const finishedCall: NativeChatBlock[] = [
  { type: 'tool-call', name: 'Bash', input: { command }, callId: 'c1', state: 'completed' },
  { type: 'tool-result', output: 'ok', callId: 'c1' }
]
const runningCall: NativeChatBlock[] = [
  { type: 'tool-call', name: 'Bash', input: { command }, callId: 'c1', state: 'running' }
]

function Run({
  blocks,
  working
}: {
  blocks: NativeChatBlock[]
  working: boolean
}): React.JSX.Element {
  const [thinking, setThinking] = useState(false)
  useEffect(() => {
    window.__setRunThinking = setThinking
    return () => {
      delete window.__setRunThinking
    }
  }, [])
  return (
    <div data-fixture-run="">
      <NativeChatRunThinkingContext value={thinking}>
        <NativeChatToolRun
          blocks={blocks}
          expandSignal={false}
          activeTurnIsWorking={working}
          trailing
          followsProse={false}
        />
      </NativeChatRunThinkingContext>
    </div>
  )
}

/** A live run between calls; `__setRunThinking` adds the quiet turn's suffix. */
export const quiet = defineFixture({
  width: 520,
  render: () => <Run blocks={finishedCall} working />
})

/** The same run once its turn ended. */
export const settled = defineFixture({
  width: 520,
  render: () => <Run blocks={finishedCall} working={false} />
})

/** The same run while its command is still going. */
export const running = defineFixture({
  width: 520,
  render: () => <Run blocks={runningCall} working />
})
