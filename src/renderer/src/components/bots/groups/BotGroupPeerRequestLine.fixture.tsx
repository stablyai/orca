import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../../native-chat/appearance/native-chat-appearance-style'
import { NativeChatTranscriptColumn } from '../../native-chat/NativeChatTranscriptColumn'
import { BotGroupPeerRequestLine } from './BotGroupPeerRequestLine'

/** A post from a program outside Orca, in a room whose owner allows them. */
export const external = defineFixture({
  width: 640,
  render: () => (
    <div data-native-chat-root className="native-chat-appearance bg-chat-pane">
      <NativeChatTranscriptColumn className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}>
        <BotGroupPeerRequestLine
          message={{
            id: 'post',
            groupId: 'room',
            sequence: 1,
            author: { kind: 'bot', id: 'external:Claude team', name: 'Claude team' },
            external: { name: 'Claude team' },
            text: 'Draft 4 is ready to watch.\nThe two camera fixes are in.',
            createdAt: 1_700_000_000_000,
            turns: []
          }}
        />
      </NativeChatTranscriptColumn>
    </div>
  )
})
