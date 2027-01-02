import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '#shared/bots/items/bot-items'
import type { BotItemPendingCommentNotice } from '#shared/bots/items/bot-item-pending-comment-row'
import { cn } from '@/lib/class-names'
import { BOT_ITEM_GUTTER } from './bot-item-gutter'
import { BotItemActivityFailed } from './BotItemReadFailed'
import { BotItemCommentCard } from './comments/BotItemCommentCard'

const AT = new Date(2026, 10, 20, 13, 10).getTime()
const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(571, { title: 'Collect the regional numbers' })
const report: BotItemEvent = {
  id: 'e1',
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: { text: 'Eleven of the fourteen regions now match last quarter to the cent.' },
  at: AT
}
const own: BotItemEvent = {
  id: 'pending:1',
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Only the four leads. I will tell the rest myself.' },
  at: AT
}

function Parts({
  retrying = false,
  offline = false,
  notices
}: {
  retrying?: boolean
  offline?: boolean
  notices: BotItemPendingCommentNotice[]
}): React.JSX.Element {
  return (
    <div className="@container">
      <div className={cn('bg-sidebar py-3', BOT_ITEM_GUTTER)}>
        <BotItemActivityFailed part="activity" retrying={retrying} onRetry={() => {}} />
        <BotItemActivityFailed part="earlier" retrying={retrying} onRetry={() => {}} />
        <div className="@container/item-activity flex flex-col">
          <BotItemCommentCard bot={bot} item={item} entry={{ event: report }} />
          {notices.map((notice) => (
            <BotItemCommentCard
              key={JSON.stringify(notice)}
              bot={bot}
              item={item}
              entry={{ event: own }}
              notice={notice}
              offline={offline}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

const FAILED: BotItemPendingCommentNotice[] = [
  { kind: 'failure', canRetry: true },
  { kind: 'failure', canRetry: true, uploadFailed: true },
  { kind: 'failure', canRetry: true, uploadFailed: true, uploadFailureReason: 'stalled' }
]

export const failed = defineFixture({ width: 400, render: () => <Parts notices={FAILED} /> })
export const failedNarrow = defineFixture({ width: 292, render: () => <Parts notices={FAILED} /> })
export const failedOffline = defineFixture({
  width: 400,
  render: () => <Parts offline notices={FAILED} />
})
// Focus stands in for hover: Discard shows in the room kept for it.
export const failedFocused = defineFixture({
  width: 400,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[role="article"] [role="alert"] button')?.focus()
    await new Promise((resolve) => setTimeout(resolve, 200))
  },
  render: () => <Parts notices={FAILED} />
})
export const retrying = defineFixture({
  width: 400,
  interact: () => new Promise((resolve) => setTimeout(resolve, 400)),
  render: () => <Parts retrying notices={[{ kind: 'sending', showAt: 0, retry: true }]} />
})
