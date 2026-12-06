import { CircleHelp } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { BotItemBody } from '@/components/bots/items/BotItemView'
import { ActivityInboxRow } from './ActivityInboxRow'
import { hover, LINKS, signedIn, store } from '@/components/bots/items/bot-item-link-chips-fixtures'
import { ActivityInboxBotItemPopoverFrame } from './ActivityInboxBotItemPopover'

const NOW = Date.now()

const item = makeTestBotItem(2910, {
  title: 'Live memory indicator reland · macOS sampling',
  description: 'Gate macOS memory sampling behind the rollout flag until perf numbers land.',
  status: 'needs_you',
  createdAt: NOW - 3_600_000,
  lastActivityAt: NOW - 60_000,
  waitingAsk: 'e2',
  question: {
    eventId: 'e2',
    text: 'How should I proceed on PR #418?',
    gist: 'How should I proceed on PR #418?'
  }
})

const events: BotItemEvent[] = [
  {
    id: 'e1',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-1' },
    data: {
      text: 'Jeff clarified that macOS sampling should stay gated behind the flag until perf numbers land.'
    },
    at: NOW - 120_000
  },
  {
    id: 'e2',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-1' },
    data: {
      text: 'How should I proceed on PR #418?',
      ask: {
        context: 'Ready to push the update to PR #418 once you confirm.',
        questions: [
          {
            prompt: 'How should I proceed on PR #418?',
            options: [
              { label: 'Gate behind flag & re-request review' },
              { label: 'Leave default on, add 5s throttle' },
              { label: 'Hold off until tomorrow’s bench run' }
            ],
            recommended: 0
          }
        ]
      }
    },
    at: NOW - 60_000
  }
]

const noop = (): void => {}

const sidePopover = (item: BotItem): React.JSX.Element => (
  <div className="flex h-[620px] bg-background text-foreground">
    <div className="w-[264px] shrink-0 border-r border-border bg-worktree-sidebar p-2">
      <div className="px-1.5 pb-2 text-xs font-semibold text-muted-foreground">Activity</div>
      <div role="list">
        <ActivityInboxBotItemPopoverFrame
          bot={fixtureCos}
          itemTitle={item.title}
          open
          onOpenChange={noop}
          onOpenInBot={noop}
          renderAnchor={(controlsId, anchorRef) => (
            <ActivityInboxRow
              ref={anchorRef}
              rowKey="item:fixture"
              avatar={<BotAvatar bot={fixtureCos} className="size-4 rounded-full" />}
              title={fixtureCos.name}
              timestamp={NOW - 120_000}
              line={item.title}
              contextIcon={<CircleHelp className="size-3" aria-hidden />}
              context="#2910 · How should I proceed on PR #418?"
              selected
              popupExpanded
              popupControlsId={controlsId}
              onOpen={noop}
            />
          )}
        >
          {(commentRef) => (
            <BotItemBody
              bot={fixtureCos}
              item={item}
              commentRef={commentRef}
              view={{
                item,
                events,
                eventsRead: true,
                hasEarlier: false,
                failed: false,
                deleted: false,
                loadEarlier: noop,
                retry: noop
              }}
            />
          )}
        </ActivityInboxBotItemPopoverFrame>
      </div>
    </div>
    <div className="flex flex-1 flex-col p-4 text-xs text-muted-foreground">
      Current workspace stays untouched while you answer the bot item.
    </div>
  </div>
)

export const openSidePopover = defineFixture({
  width: 720,
  render: () => sidePopover(item)
})

/** Hovering a PR chip in the item's header: its GitHub card opens over the popover, not under it. */
export const hoverPrChipCard = defineFixture({
  width: 720,
  store,
  setup: signedIn(),
  render: () => sidePopover({ ...item, links: LINKS }),
  // The popover portals to <body>, outside the fixture frame.
  interact: () => hover(document.body, '#41230')
})
