import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatWorkingStatus } from '../../native-chat/conversation/turns/NativeChatWorkingStatus'
import { BotGroupSideChatAction } from './BotGroupSideChatAction'

const reply: AgentJournalRenderItem = {
  itemId: 'reply',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'The plan is ready.' }]
  }
}

function SideChatTurn({ withSideChat = true }: { withSideChat?: boolean }): React.JSX.Element {
  const sideChat = withSideChat
    ? ({
        support: { kind: 'known', fork: 'checkpoint' },
        pendingItemId: null,
        contextFloorSequence: 0,
        forkableItemIds: new Set([reply.itemId]),
        latestTurnForkableItemIds: new Set([reply.itemId]),
        inheritedThroughSequence: 0,
        request: async () => ({})
      } satisfies React.ComponentProps<typeof BotGroupSideChatAction>['sideChat'] & object)
    : undefined
  return (
    <div className="native-chat-appearance bg-chat-pane p-5">
      <NativeChatWorkingStatus
        bot={{ name: 'Triage', src: null, fallback: 'T', showName: true }}
        startedAt={1}
        workedSeconds={45}
        actions={
          <BotGroupSideChatAction botName="Triage" items={[reply]} ready sideChat={sideChat} />
        }
      />
    </div>
  )
}

export const ready = defineFixture({ width: 420, render: () => <SideChatTurn /> })

export const before = defineFixture({
  width: 420,
  render: () => <SideChatTurn withSideChat={false} />
})
