// A side chat where one message becomes three items, and the owner writes with most of what Markdown draws.
import { createSampleBotJournal } from './sample-journal'
import type { SampleItems } from './sample-items'
import { SAMPLE_FOLDER } from './sample-cast'
import type { SampleBotChat } from './sample-bike-shop'

export function rideWeekChat(items: SampleItems, startAt: number): SampleBotChat {
  const sessionId = 'sample-juniper-ride-week'
  const title = 'Club ride week'
  const chat = createSampleBotJournal(sessionId, startAt)
  const madeHere = { chat: { id: sessionId, kind: 'chat' as const, title } }
  const cards = { uid: 'sample-item-21', number: 21, title: 'Route cards for the club ride' }
  const stand = { uid: 'sample-item-22', number: 22, title: 'Repair stand at the start line' }
  const loan = { uid: 'sample-item-23', number: 23, title: 'Two loan bikes ready by Friday' }

  chat.person(
    [
      'Three things for the club ride on Saturday:',
      '',
      '1. Print 40 route cards from `route.gpx`, like [last year’s cards](https://larkspur-cycles.example.com/ride-cards).',
      '2. Get us a spot for the repair stand at the start line.',
      '3. Have 2 loan bikes ready by **Friday**.'
    ].join('\n'),
    {
      blocks: [{ type: 'image-ref', path: `${SAMPLE_FOLDER}/route-map.png`, alt: 'route-map.png' }]
    }
  )
  chat.tool('Read', { file_path: `${SAMPLE_FOLDER}/rides/route.gpx` }, '<gpx>')
  items.add(cards.number, cards.title, { ...madeHere, status: 'working' })
  items.add(stand.number, stand.title, { ...madeHere, status: 'waiting' })
  items.add(loan.number, loan.title, madeHere)
  chat.note('w902', [
    { ...cards, status: 'working', event: 'made' },
    { ...stand, status: 'waiting', event: 'made' },
    { ...loan, status: 'planned', event: 'made' }
  ])
  chat.say(
    [
      'All three are on the list:',
      '',
      '- **Route cards:** laying them out now. You’ll see a proof before the 40 are printed.',
      '- **Repair stand:** I’ve asked the club for a spot next to the sign-in table and am waiting to hear back.',
      '- **Loan bikes:** planned for Thursday, once the 2 blue ones are back from rental.'
    ].join('\n')
  )
  chat.wait(12)
  chat.person(
    [
      'The start times changed. Put these on the cards:',
      '',
      '```text',
      '08:30  Long loop, 62 km',
      '09:15  Short loop, 24 km',
      '```'
    ].join('\n')
  )
  chat.note('w903', [
    { ...cards, status: 'working', event: 'commented', text: 'New start times: 08:30 and 09:15.' }
  ])
  chat.say('Both start times are on the cards. The proof will be here in about an hour.')
  chat.end()
  return { sessionId, items: chat.items, submissions: chat.submissions }
}
