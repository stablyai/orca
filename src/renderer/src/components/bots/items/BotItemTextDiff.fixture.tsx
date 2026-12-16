import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { BotItemActivityList } from './BotItemActivityList'

const item = makeTestBotItem(12, {
  title: 'Plan the garden club picnic',
  owner: { botId: fixtureCos.id, name: 'Picnic helper' },
  status: 'working'
})

const BEFORE = `**Place.** [Maple Hill](https://parks.example.com/maple-hill/visit/opening-hours) has shade, tables and a tap. [Our booking](https://parks.example.com/bookings/picnic-table) ожидает ответа от парка. Столы стоят у пруда, рядом есть парковка и детская площадка.
**Food.** Nine people answered the menu poll and lemonade leads. Bring a blanket if you have one. Sandwiches and fruit are not assigned to anyone yet.
**Music.** Robin brings the speaker and Sam makes the playlist.
**Games.** The kite corner opens first. The sack race starts after lunch.

### Earlier notes
The club voted for a picnic over a museum trip.
Five invitations are still unanswered.`

const AFTER = `**Place.** [Maple Hill](https://parks.example.com/maple-hill/visit/opening-hours) has shade, tables and a tap. [Our booking](https://parks.example.com/bookings/picnic-table) подтверждена до самого вечера. Столы стоят у пруда, рядом есть парковка и детская площадка.
**Food.** Twelve people answered the menu poll and iced tea leads. Bring a blanket if you have one. Sandwiches are assigned to Alex.
**Music.** Robin brings the speaker and Sam makes the playlist.
**Games.** The kite corner opens first. The sack race starts after lunch.

### Earlier notes
The club voted for a picnic over a museum trip.
Two invitations are still unanswered.
The rain plan is the library hall.`

function edited(fields: Record<string, { from: string | null; to: string | null }>) {
  const events: BotItemEvent[] = [
    {
      id: 'e1',
      kind: 'edited',
      actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
      data: { fields },
      at: new Date(2026, 9, 5, 9, 0).getTime()
    }
  ]
  return (width: number, showMore = false) =>
    defineFixture({
      width,
      render: () => (
        <div className="bg-sidebar px-3.5 py-3">
          <BotItemActivityList bot={fixtureCos} item={item} events={events} />
        </div>
      ),
      interact: async (frame) => {
        const closed = () => frame.querySelector<HTMLElement>('button[aria-expanded="false"]')
        const clicks = Object.keys(fields).length + (showMore ? 1 : 0)
        for (let i = 0; i < clicks; i += 1) {
          closed()?.click()
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
        }
      }
    })
}

const description = edited({ description: { from: BEFORE, to: AFTER } })
export const descriptionEdit = description(620)
export const descriptionEditNarrow = description(340)
export const descriptionEditFull = description(620, true)
export const titleAndDoneMeans = edited({
  title: { from: 'Plan the picnic', to: 'Plan the garden club picnic' },
  doneMeans: { from: null, to: 'Everyone has the time and place' }
})(620)
export const rewritten = edited({
  description: { from: BEFORE, to: 'The picnic is planned. See you at the pond.' }
})(620)
