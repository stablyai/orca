import { createRef } from 'react'
import { mascotAvatar } from '#shared/bot-avatar'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import type { BotGroupPostMark } from '#shared/bots/groups/bot-group-room-marks'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { NativeChatTranscriptColumn } from '@/components/native-chat/NativeChatTranscriptColumn'
import { MessageRow } from '@/components/native-chat/messages/rows/NativeChatMessageRow'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'
import { BotGroupPostActions, BotGroupPostMarks } from './BotGroupPostTools'
import { BotGroupPostedRow } from './BotGroupPostedRow'
import { BotGroupTurn } from './BotGroupTurn'
import { BotGroupMarksContext } from './use-bot-group-marks'

const you = { id: null, name: 'Owner' }
const gus = { id: 'gus', name: 'Gus' }
const posted: BotGroupMessage = {
  id: 'posted',
  groupId: 'group',
  sequence: 2,
  author: { kind: 'bot', ...gus },
  posted: true,
  text: 'Plan review for **DEMO-12** starts here. Verdicts go in this thread.',
  createdAt: 1,
  turns: []
}
const marks: BotGroupPostMark[] = [
  { postId: 'owner', reactions: [{ emoji: '👀', by: [gus] }], edit: { text: '', at: 1 } },
  { postId: 'posted', reactions: [{ emoji: '👍', by: [you, gus] }] },
  {
    postId: 'op',
    reactions: [
      { emoji: '✅', by: [you] },
      { emoji: '🎉', by: [gus] }
    ],
    edit: { text: 'Approved, with one correction: the rollout is **25%**, not 50%.', at: 1 }
  }
]

/** An owner's post, a bot's own post and an edited reply, each with its reactions. */
export const marked = defineFixture({
  width: 680,
  render: () => (
    <BotGroupMarksContext
      value={{
        groupId: 'group',
        threadId: undefined,
        byPost: new Map(marks.map((mark) => [mark.postId, mark])),
        react: () => {},
        edit: async () => {},
        openThread: () => {}
      }}
    >
      <div data-native-chat-root className="p-4">
        <NativeChatTranscriptColumn className="space-y-6 py-6">
          <div className="group/post relative">
            <MessageRow
              message={{
                id: 'owner',
                role: 'user',
                blocks: [{ type: 'text', text: 'Can you both review the DEMO-12 plan?' }],
                timestamp: 1,
                source: 'transcript'
              }}
              expandSignal={false}
              runtimeContext={null}
              onScrollMessageToTop={() => {}}
            />
            <BotGroupPostMarks postId="owner" className="justify-end" />
            <BotGroupPostActions
              postId="owner"
              editText="Can you both review the DEMO-12 plan?"
              className="absolute bottom-0 left-0"
            />
          </div>
          <BotGroupPostedRow
            message={posted}
            hostId="local"
            files={null}
            roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
            tabId="room-tab"
            isVisible
            scrollMessageToTop={() => {}}
          />
          <BotGroupTurn
            hostId="local"
            groupId="group"
            turn={{
              operationId: 'op',
              botId: 'triage',
              botName: 'Triage',
              avatar: mascotAvatar('F1'),
              agent: 'claude',
              sessionId: 'bot-group-member-1',
              reply: 'Approved. The rollout is 50%.',
              outcome: 'success',
              durationMs: 9_000
            }}
            files={null}
            roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
            roomRows={new BotGroupTranscriptRows()}
            tabId="room-tab"
            isVisible
            onStop={() => {}}
            onReply={() => {}}
            scrollMessageToTop={() => {}}
          />
        </NativeChatTranscriptColumn>
      </div>
    </BotGroupMarksContext>
  )
})
