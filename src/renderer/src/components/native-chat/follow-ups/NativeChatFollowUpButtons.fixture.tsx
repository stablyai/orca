import { defineFixture } from '../../../component-fixtures/component-fixture'
import { MessageRow } from '../messages/rows/NativeChatMessageRow'
import { NativeChatFollowUpsContext } from './native-chat-follow-ups'

const reply = `The plan covers the migration, but not how to undo it.

\`\`\`next
[
  {"label":"List action items","prompt":"List the action items in the plan, with an owner for each.","reason":"See what still needs to be done."},
  {"label":"Find risks","prompt":"Review the plan for risks and missing steps."}
]
\`\`\``

function Reply({ ready = true, latest = true }: { ready?: boolean; latest?: boolean }) {
  return (
    <NativeChatFollowUpsContext
      value={{
        sessionId: 'session',
        reply: latest ? { itemId: 'reply', revision: 1 } : null,
        ready,
        send: () => {}
      }}
    >
      <MessageRow
        message={{
          id: 'reply',
          journalRevision: 1,
          role: 'assistant',
          timestamp: 0,
          source: 'transcript',
          blocks: [{ type: 'text', text: reply }]
        }}
        expandSignal={false}
        onScrollMessageToTop={() => {}}
      />
    </NativeChatFollowUpsContext>
  )
}

export const offered = defineFixture({ width: 560, render: () => <Reply /> })
export const chatBusy = defineFixture({ width: 560, render: () => <Reply ready={false} /> })
/** An answered or older reply shows the fence as it was written. */
export const olderReply = defineFixture({ width: 560, render: () => <Reply latest={false} /> })
