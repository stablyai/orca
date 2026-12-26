import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../../shared/bots/items/bot-items'
import { BotItemPaneFrame } from '../BotItemPane'
import { BotItemBody } from '../BotItemView'
import type { BotItemWalkState } from '../use-bot-item-walk'

// Event lines in the real item pane: at a 340px pane each time sits under its line, aligned with
// the text; at 560px it stays beside. The fixture frame's p-4 takes 32px, so each fixture is 32px
// wider than the pane it shows.
const item = makeTestBotItem(6, {
  title: 'Ship the share dialog',
  description: 'Finish the share dialog from the design thread and open a PR.',
  owner: { botId: fixtureCos.id, name: 'Builder' },
  status: 'working',
  doneMeans: 'PR is open with screenshots'
})
const AT = 1_700_000_000_000
const ASKER = { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' } as const
const events: BotItemEvent[] = [
  { id: 'n1', kind: 'made', actor: ASKER, data: {}, at: AT },
  {
    id: 'n2',
    kind: 'status',
    actor: ASKER,
    data: {
      from: 'working',
      to: 'needs_you',
      note: 'Two reviews are in; the second wants the release notes trimmed before sign-off.'
    },
    at: AT + 31 * 60_000
  },
  {
    id: 'n3',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Trim them to the three user-facing lines.' },
    at: AT + 40 * 60_000
  },
  {
    id: 'n4',
    kind: 'status',
    actor: ASKER,
    data: {
      from: 'needs_you',
      to: 'working',
      note: 'Signed in again; the build list showed release-2026-11-20-x86_64-linux at 14:58, all fine.'
    },
    at: AT + 62 * 60_000
  }
]

const walk: BotItemWalkState = {
  uid: item.uid,
  place: { index: 3, total: 14 },
  pending: false,
  failed: false,
  canStep: () => true,
  open: () => {},
  step: () => {},
  retry: () => {},
  markGone: () => {},
  close: () => null
}

function Pane(): React.JSX.Element {
  return (
    <div className="flex h-[860px] flex-col">
      <BotItemPaneFrame walk={walk} offline={false} onBack={() => {}}>
        {({ comment, nav }) => (
          <BotItemBody
            commentRef={comment}
            nav={nav}
            bot={fixtureCos}
            item={item}
            view={{
              item,
              events,
              eventsRead: true,
              refreshed: true,
              hasEarlier: false,
              failed: false,
              deleted: false,
              loadEarlier: () => {},
              retry: () => {}
            }}
          />
        )}
      </BotItemPaneFrame>
    </div>
  )
}

/** The item's own scroll at the bottom, where the Activity ends. */
async function scrollToActivity(frame: HTMLElement): Promise<void> {
  const scroller = frame.querySelector<HTMLElement>('[role="region"]')!
  scroller.scrollTop = scroller.scrollHeight
  scroller.dispatchEvent(new Event('scroll'))
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

function eventsAt(paneWidth: number) {
  return defineFixture({
    width: paneWidth + 32,
    render: () => <Pane />,
    interact: scrollToActivity
  })
}
export const eventLinesPane340 = eventsAt(340)
export const eventLinesPane560 = eventsAt(560)
