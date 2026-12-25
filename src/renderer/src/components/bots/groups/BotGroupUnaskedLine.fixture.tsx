import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BOT_GROUP_TRANSCRIPT_COLUMN_CLASS } from '../../native-chat/appearance/native-chat-appearance-style'
import { NativeChatTranscriptColumn } from '../../native-chat/NativeChatTranscriptColumn'
import { MessageRow } from '../../native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupUnaskedLine } from './BotGroupUnaskedLine'

function Room({ notice }: { notice: boolean }): React.JSX.Element {
  return (
    <div data-native-chat-root className="native-chat-appearance bg-chat-pane">
      <NativeChatTranscriptColumn className={BOT_GROUP_TRANSCRIPT_COLUMN_CLASS}>
        <div className="space-y-5">
          <MessageRow
            message={{
              id: 'post',
              role: 'user',
              blocks: [{ type: 'text', text: 'please check the build' }],
              timestamp: 1_700_000_000_000,
              source: 'transcript'
            }}
            expandSignal={false}
            structuredAttachments
            runtimeContext={null}
            onScrollMessageToTop={() => {}}
          />
          {notice ? <BotGroupUnaskedLine /> : null}
        </div>
      </NativeChatTranscriptColumn>
    </div>
  )
}

/** An unmentioned post in an "Only when mentioned" group: the post, then the notice. */
export const unasked = defineFixture({
  width: 640,
  render: () => <Room notice />
})

/** The same post with nothing under it, as the room drew it before the notice. */
export const silent = defineFixture({
  width: 640,
  render: () => <Room notice={false} />
})
