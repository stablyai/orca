import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatLiveLine } from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { useNativeChatStartingActivity } from '../../session/status/use-native-chat-starting-activity'
import { NativeChatTurnActivityLine } from './NativeChatTurnActivityLine'

const STARTING_SERVERS = ['github', 'linear', 'postgres']

const awaited: NativeChatLiveLine = {
  thinking: false,
  stopping: false,
  activityText: null,
  waitingFor: 'Claude',
  reasoning: null
}

export const sending = defineFixture({
  width: 360,
  render: () => <NativeChatTurnActivityLine line={{ ...awaited, delivering: true }} />
})

export const waiting = defineFixture({
  width: 360,
  render: () => <NativeChatTurnActivityLine line={awaited} />
})

function StartingWithMcpServersLine(): React.JSX.Element {
  const activity = useNativeChatStartingActivity(STARTING_SERVERS, 'OpenCode')
  return (
    <NativeChatTurnActivityLine
      line={{ ...awaited, delivering: true, activityText: activity?.text ?? null }}
    />
  )
}

export const startingWithMcpServers = defineFixture({
  width: 560,
  render: () => <StartingWithMcpServersLine />
})

export const waitingOnBackgroundBefore = defineFixture({
  width: 480,
  render: () => (
    <NativeChatTurnActivityLine
      line={{
        thinking: true,
        stopping: false,
        activityText: null,
        waitingFor: null,
        reasoning: null
      }}
    />
  )
})

export const waitingOnBackgroundTasks = defineFixture({
  width: 480,
  render: () => (
    <NativeChatTurnActivityLine
      line={{
        thinking: false,
        stopping: false,
        activityText: 'Waiting on 2 subagents and 1 command',
        backgroundWait: { backgroundTasks: 1, subagents: 2, commandsOnly: true },
        waitingFor: null,
        reasoning: null
      }}
    />
  )
})
