import { useState } from 'react'
import { CircleHelp } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotItemBody } from '@/components/bots/items/BotItemView'
import { ActivityInboxRow } from './ActivityInboxRow'
import {
  hover,
  LINKS,
  signedIn,
  store,
  wait
} from '@/components/bots/items/links/bot-item-link-chips-fixtures'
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

const sampleImage = (accent: string, heading: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    [
      '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">',
      '<rect width="960" height="600" fill="#f8fafc"/>',
      `<rect width="960" height="68" fill="${accent}"/>`,
      `<text x="36" y="42" fill="#ffffff" font-family="system-ui,sans-serif" font-size="22" font-weight="600">${heading}</text>`,
      '<rect x="36" y="104" width="420" height="190" rx="14" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>',
      '<rect x="492" y="104" width="432" height="190" rx="14" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>',
      '<rect x="36" y="326" width="888" height="234" rx="14" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>',
      `<polyline points="72,516 200,450 340,478 480,398 630,420 780,362 884,382" fill="none" stroke="${accent}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
      '</svg>'
    ].join('')
  )}`

const imageEvents: BotItemEvent[] = [
  {
    id: 'e-img',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-1' },
    data: {
      text: 'Attached the two mock verification screenshots for review.',
      images: [
        {
          path: sampleImage('#1e293b', 'Mock Dashboard Overview'),
          name: 'dashboard-overview.png',
          bytes: 4096
        },
        {
          path: sampleImage('#1d4ed8', 'Mock Latency Breakdown'),
          name: 'latency-breakdown.png',
          bytes: 3840
        }
      ]
    },
    at: NOW - 90_000
  },
  ...events
]

const noop = (): void => {}

function SidePopover({
  item,
  shownEvents = events
}: {
  item: BotItem
  shownEvents?: BotItemEvent[]
}): React.JSX.Element {
  const [open, setOpen] = useState(true)
  return (
    <div className="flex h-[620px] bg-background text-foreground">
      <div className="w-[264px] shrink-0 border-r border-border bg-worktree-sidebar p-2">
        <div className="px-1.5 pb-2 text-xs font-semibold text-muted-foreground">Activity</div>
        <div role="list">
          <ActivityInboxBotItemPopoverFrame
            bot={fixtureCos}
            itemTitle={item.title}
            open={open}
            onOpenChange={setOpen}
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
                popupExpanded={open}
                popupControlsId={controlsId}
                onOpen={() => setOpen(true)}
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
                  events: shownEvents,
                  eventsRead: true,
                  refreshed: true,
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
}

export const openSidePopover = defineFixture({
  width: 720,
  render: () => <SidePopover item={item} />
})

/** Hovering a PR chip in the item's header: its GitHub card opens over the popover, not under it. */
export const hoverPrChipCard = defineFixture({
  width: 720,
  store,
  setup: signedIn(),
  render: () => <SidePopover item={{ ...item, links: LINKS }} />,
  // The popover portals to <body>, outside the fixture frame.
  interact: () => hover(document.body, '#41230')
})

/** Opening a comment image from the floating item card: the media viewer stacks above the popover. */
export const openImagePreview = defineFixture({
  width: 1080,
  store,
  setup: () => stubBots([fixtureCos]),
  render: () => <SidePopover item={item} shownEvents={imageEvents} />,
  interact: async () => {
    const deadline = Date.now() + 2000
    let tile: HTMLButtonElement | null = null
    while (Date.now() < deadline) {
      tile = document.body.querySelector<HTMLButtonElement>('[data-bot-item-comment-images] button')
      if (tile) {
        break
      }
      await wait(50)
    }
    if (!tile) {
      throw new Error('Missing comment image tile')
    }
    tile.click()
    await wait(250)
  }
})
