// A chat that moves between four items and back, opening with a reply longer than two screens.
import { createSampleBotJournal } from './sample-journal'
import type { SampleItems } from './sample-items'
import { SAMPLE_FOLDER } from './sample-cast'
import type { SampleBotChat } from './sample-bike-shop'

const PLAN = [
  'Here is a full plan for the open day on Saturday 21 March. It fits the three of you and the space in front of the shop.',
  '',
  '## The day, hour by hour',
  '| Time | What happens | Who |',
  '| --- | --- | --- |',
  '| 8:30 | Tables out, coffee on | Everyone |',
  '| 10:00 | Doors open, free safety checks start | You |',
  '| 11:00 | Puncture repair class, 8 places | Basil |',
  '| 13:00 | Short group ride, 12 km | Club volunteer |',
  '| 14:30 | Second puncture class, 8 places | Basil |',
  '| 16:00 | Raffle, then tidy up | Everyone |',
  '',
  '## The route for the group ride',
  'It stays on quiet roads and the river path, and passes the shop halfway, so anyone tired can stop there.',
  '',
  `![The 12 km loop](${SAMPLE_FOLDER}/route-map.png)`,
  '',
  '## What it costs',
  '| Item | Quantity | Cost |',
  '| --- | ---: | ---: |',
  '| Coffee and cups | 120 | $60 |',
  '| Patch kits for the classes | 16 | $48 |',
  '| Raffle prize: a full tune-up | 1 | $85 |',
  '| Printed signs | 6 | $30 |',
  '| **Total** | | **$223** |',
  '',
  '## Sign-ups for the classes',
  'Each class takes 8 people. The sign-up form needs these lines on the site:',
  '',
  '```yaml',
  'open_day:',
  '  date: 2026-03-21',
  '  classes:',
  '    - start: "11:00"',
  '      places: 8',
  '    - start: "14:30"',
  '      places: 8',
  '  waiting_list: true',
  '```',
  '',
  '## How the stands are laid out',
  `![Where each stand goes](${SAMPLE_FOLDER}/booking-page.png)`,
  '',
  '1. **Safety checks** go closest to the door, because that is where the tools are.',
  '2. **Classes** sit under the awning, so a shower does not stop them.',
  '3. **Coffee** goes by the bike racks: people wait there anyway.',
  '',
  '## Still open',
  '- The club has not named its ride volunteer yet. I’ll ask again on Thursday.',
  '- The council wants 5 days’ notice for tables on the pavement. The form is filled in and needs your signature.',
  '',
  '> Last spring 90 people came between 10:00 and 13:00, so the busy part is the morning.'
].join('\n')

export function openDayChat(items: SampleItems, startAt: number, chatEnd: number): SampleBotChat {
  const sessionId = 'sample-juniper-open-day'
  const title = 'Spring open day'
  const chat = createSampleBotJournal(sessionId, startAt)
  const madeHere = { chat: { id: sessionId, kind: 'chat' as const, title } }
  const plan = { uid: 'sample-item-31', number: 31, title: 'Plan for the spring open day' }
  const table = { uid: 'sample-item-32', number: 32, title: 'Second-hand bike table' }
  const helmets = {
    uid: 'sample-item-33',
    number: 33,
    title: 'Helmet fitting corner for children, with loan sizes'
  }
  const rain = { uid: 'sample-item-34', number: 34, title: 'Rain plan' }
  const ago = (minutes: number) => ({ lastActivityAt: chatEnd - minutes * 60_000 })
  items.add(plan.number, plan.title, { ...madeHere, status: 'working', ...ago(35) })
  items.add(table.number, table.title, { ...madeHere, status: 'waiting', ...ago(18) })
  items.add(helmets.number, helmets.title, { ...madeHere, status: 'done', ...ago(35) })
  items.add(rain.number, rain.title, { ...madeHere, ...ago(24) })
  // Moved here from another chat, so nothing here is about them.
  items.add(35, 'Permit for the street tent', { ...madeHere, status: 'needs_you', ...ago(9) })
  items.add(36, 'Volunteers for the gate', { ...madeHere, status: 'working', ...ago(190) })

  chat.person('We’re doing an open day on 21 March. Can you put a plan together?')
  chat.note('w910', [{ ...plan, status: 'working', event: 'made' }])
  chat.say(PLAN)

  chat.wait(9)
  chat.person('Let’s also have a table with second-hand bikes. About 6 of them.')
  chat.note('w911', [{ ...table, status: 'waiting', event: 'made' }])
  chat.say(
    [
      'Six fit on one table and a rack beside it. These are ready to sell:',
      '',
      '- 2 city bikes at $140',
      '- 3 children’s bikes at $65',
      '- 1 touring bike at $320',
      '',
      'I’m waiting for the serial number check before they get price tags.'
    ].join('\n')
  )

  chat.wait(4)
  chat.person('How many people came last spring?')
  chat.say('About 140 over the day, 90 of them before 13:00.')

  chat.wait(15)
  chat.person('Children’s helmets: could someone fit them properly on the day?')
  chat.note('w912', [{ ...helmets, status: 'done', event: 'made' }])
  chat.say(
    'Yes. There’s a corner by the till with a mirror and 5 loan sizes, and Basil has the fitting card. That one is done.'
  )

  chat.wait(7)
  chat.person('Make one poster that covers all of it.')
  chat.note('w913', [
    { ...plan, status: 'working', event: 'commented', text: 'Poster covers the whole day.' },
    { ...table, status: 'waiting', event: 'commented', text: 'On the poster.' },
    { ...helmets, status: 'done', event: 'commented', text: 'On the poster.' }
  ])
  chat.say(
    [
      'The poster names the classes, the ride, the second-hand table and the helmet corner.',
      '',
      `![The poster](${SAMPLE_FOLDER}/price-board.png)`,
      '',
      'It prints on A3. I left out the raffle, so people hear about it on the day.'
    ].join('\n')
  )

  chat.wait(11)
  chat.person('And if it rains?')
  chat.note('w914', [{ ...rain, status: 'planned', event: 'made' }])
  chat.say(
    'Then the classes move into the workshop and the ride becomes a route talk. I’ll check the forecast on Thursday and tell you which plan it is.'
  )

  chat.wait(6)
  chat.person('Put the touring bike at $300.')
  chat.note('w915', [
    { ...table, status: 'waiting', event: 'commented', text: 'Touring bike is now $300.' }
  ])
  chat.say('Done, the touring bike is $300.')
  chat.end()
  return { sessionId, items: chat.items, submissions: chat.submissions }
}

const ERRANDS = [
  'Order inner tubes for the spring',
  'New sign above the workshop door',
  'Reply to the school about loan bikes',
  'Fix the leaking pump hose',
  'Move the shop phone to the new plan',
  'Price list for wheel truing',
  'Photos of the restored tandem',
  'Collect the unclaimed repairs',
  'Insurance papers for the van',
  'Replace the bell on the front door',
  'Gift cards for the summer',
  'Winter gloves back into storage',
  'Air compressor service',
  'Thank-you note to the river volunteers'
]

/** One short turn per item, for a list longer than its room. */
export function errandsChat(items: SampleItems, startAt: number): SampleBotChat {
  const sessionId = 'sample-juniper-errands'
  const title = 'Errands'
  const chat = createSampleBotJournal(sessionId, startAt)
  const statuses = ['done', 'working', 'planned', 'waiting'] as const
  for (const [index, name] of ERRANDS.entries()) {
    const number = 41 + index
    const status = statuses[index % statuses.length] ?? 'planned'
    items.add(number, name, { chat: { id: sessionId, kind: 'chat', title }, status })
    chat.person(`${name}, please.`)
    chat.note(`w94${index}`, [
      { uid: `sample-item-${number}`, number, title: name, status, event: 'made' }
    ])
    chat.say('It’s on the list.')
    chat.wait(4)
  }
  chat.end()
  return { sessionId, items: chat.items, submissions: chat.submissions }
}
