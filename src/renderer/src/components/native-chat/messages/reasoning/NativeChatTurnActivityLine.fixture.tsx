import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatLiveLine } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { nativeChatBackgroundWaitActivity } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { NativeChatTurnActivityLine } from './NativeChatTurnActivityLine'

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

export const backgroundWait = defineFixture({
  width: 360,
  render: () => (
    <NativeChatTurnActivityLine
      line={{
        ...awaited,
        waitingFor: 'Antigravity',
        activityText: nativeChatBackgroundWaitActivity(2)
      }}
    />
  )
})
