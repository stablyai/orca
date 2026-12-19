import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { BotItemBody } from './BotItemView'

const AT = new Date(2026, 9, 5, 9, 0).getTime()
const item = makeTestBotItem(12, {
  title: 'Plan the garden club picnic',
  description: 'Pick a park, collect the menu and send the invitations.',
  owner: { botId: fixtureCos.id, name: 'Picnic helper' },
  status: 'working',
  doneMeans: 'Everyone has the time and place'
})
const UPDATES = [
  'Compared three parks. Maple Hill has shade and tables.',
  'Maple Hill it is. Please book the big table.',
  'Booked the big table from noon to four.',
  'Nine people answered the menu poll; lemonade leads.',
  'Let us add something for the kids too.',
  'Added a kite corner and a sack race to the plan.'
]
const events: BotItemEvent[] = Array.from({ length: 30 }, (_, index) => ({
  id: `j${index}`,
  kind: 'commented',
  actor:
    index % 3 === 1
      ? { kind: 'owner' }
      : { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: { text: UPDATES[index % UPDATES.length] },
  at: AT + index * 20 * 60_000
}))

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400))

function scrolled(to: (scroller: HTMLElement) => number, jump = false) {
  return defineFixture({
    width: 520,
    render: () => (
      <div className="flex h-[620px] flex-col bg-sidebar">
        <BotItemBody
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
      </div>
    ),
    interact: async (frame) => {
      await settle()
      const scroller = frame.querySelector<HTMLElement>('[role="region"]')!
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }))
      scroller.scrollTop = to(scroller)
      await settle()
      if (jump) {
        frame.querySelector<HTMLElement>('button[aria-label="Jump to top"]')!.click()
        await settle()
        if (scroller.scrollTop !== 0) {
          throw new Error(`Jump to top stopped at ${scroller.scrollTop}`)
        }
      }
    }
  })
}

export const midway = scrolled((scroller) => scroller.scrollHeight / 2)
export const atEnd = scrolled((scroller) => scroller.scrollHeight)
export const nearTop = scrolled(() => 200)
export const afterJump = scrolled((scroller) => scroller.scrollHeight, true)
