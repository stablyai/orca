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

const blocks: NativeChatBlock[] = [
  {
    type: 'tool-call',
    name: 'Bash',
    input: { command: 'pnpm test src/renderer/src/components/native-chat --maxWorkers=2' },
    callId: 'c1',
    state: 'completed'
  },
  { type: 'tool-result', output: 'ok', callId: 'c1' }
]

function QuietRun(): React.JSX.Element {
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
          activeTurnIsWorking
          trailing
          followsProse={false}
        />
      </NativeChatRunThinkingContext>
    </div>
  )
}

/** A live run between calls; `__setRunThinking` adds the quiet turn's suffix. */
export const quiet = defineFixture({ width: 520, render: () => <QuietRun /> })
