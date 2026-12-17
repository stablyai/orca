import { useEffect, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatRunThinkingContext } from '../../conversation/slots/use-native-chat-shown-live-line'
import { NativeChatToolRun } from './NativeChatToolRun'

const command = 'pnpm test src/renderer/src/components/native-chat --maxWorkers=2'

function Run({ running, working }: { running?: boolean; working: boolean }): React.JSX.Element {
  const [thinking, setThinking] = useState(false)
  useEffect(() => {
    Reflect.set(window, '__setRunThinking', setThinking)
    return () => void Reflect.deleteProperty(window, '__setRunThinking')
  }, [])
  const state = running ? 'running' : 'completed'
  const blocks: NativeChatBlock[] = [
    { type: 'tool-call', name: 'Bash', input: { command }, callId: 'c1', state },
    ...(running ? [] : [{ type: 'tool-result' as const, output: 'ok', callId: 'c1' }])
  ]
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

export const quiet = defineFixture({ width: 520, render: () => <Run working /> })
export const settled = defineFixture({ width: 520, render: () => <Run working={false} /> })
export const running = defineFixture({ width: 520, render: () => <Run running working /> })
