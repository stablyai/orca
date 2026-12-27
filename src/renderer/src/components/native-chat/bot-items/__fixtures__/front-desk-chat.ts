// A chat other chats write to: its replies answer mail and the owner, and record nothing on an item.
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentMessageSender } from '#shared/agent-session/journal/agent-session-message-source'
import { SAMPLE_BOT, SAMPLE_FOLDER, SAMPLE_OTHER_BOT } from './sample-cast'
import { createSampleBotJournal, type SampleMail } from './sample-journal'
import type { SampleItems } from './sample-items'
import type { SampleBotChat } from './sample-bike-shop'

/** The bot's own chats by id, as its host names them. */
export const SAMPLE_CHAT_TITLES: Readonly<Record<string, string>> = {
  'sample-juniper-workshop': 'Workshop',
  'sample-juniper-window': 'Window display',
  'sample-juniper-rentals': 'Rental bikes'
}

/** Mail from any chat in a bot's home is signed with the bot's name. */
function ownChat(id: string): AgentMessageSender {
  return {
    party: {
      address: `orca_session_id:${id}`,
      terminalHandle: null,
      orcaSessionId: testOrcaSessionId(id)
    },
    name: SAMPLE_BOT.name,
    bot: true,
    relation: 'none',
    agent: 'claude'
  }
}

const mailFrom = (
  { party }: AgentMessageSender,
  messageId: string,
  subject: string,
  body: string
): SampleMail => ({ messageId, from: party.address, type: 'status', subject, body })

export function frontDeskChat(items: SampleItems, startAt: number): SampleBotChat {
  const sessionId = 'sample-juniper-front-desk'
  const title = 'Front desk'
  const chat = createSampleBotJournal(sessionId, startAt)
  const workshop = ownChat('sample-juniper-workshop')
  const tells = (messageId: string, subject: string, body: string): void =>
    chat.mail({ sender: workshop, mail: mailFrom(workshop, messageId, subject, body) })
  const inWorkshop = { id: 'sample-juniper-workshop', kind: 'chat' as const, title: 'Workshop' }
  const stand = { uid: 'sample-item-61', number: 61, title: 'Second repair stand' }
  items.add(stand.number, stand.title, {
    chat: { id: sessionId, kind: 'chat', title },
    status: 'working'
  })
  items.add(62, 'True the 6 waiting wheels', { chat: inWorkshop, status: 'done' })
  items.add(63, 'Sort the rim tape drawer', { chat: inWorkshop, status: 'working' })

  chat.person('Can we take a second repair stand this month?')
  chat.note('w961', [{ ...stand, status: 'working', event: 'made' }])
  chat.say('There’s room for one by the back wall. I’m comparing 2 models and will tell you which.')

  chat.wait(8)
  chat.person('I closed the workshop chat. Will its results come here?')
  chat.say('Yes. I asked it to send them here too, and I’ll pass them on to you.')

  chat.wait(12)
  tells(
    'sample-m61',
    'Wheel truing is caught up',
    'All 6 wheels are done and tagged: [True the 6 waiting wheels](item:62).'
  )
  chat.tool('Read', { file_path: `${SAMPLE_FOLDER}/repairs.csv` }, '6 done')
  chat.say(
    [
      'The workshop chat sent its result: **all 6 wheels are done** and tagged for pickup.',
      '',
      '- 4 can go out today',
      '- 2 wait for new rim tape, due Thursday'
    ].join('\n')
  )

  chat.wait(5)
  tells('sample-m62', 'Loan bike back', 'The blue loan bike is back in its place.')
  chat.say('NO_REPLY')

  chat.wait(5)
  tells('sample-m63', 'Two more things', 'The drawer is sorted and the compressor is serviced.')
  chat.say(
    [
      'Two more results from the workshop chat:',
      '',
      '- **Rim tape**: the drawer is sorted by width.',
      '- **Compressor**: serviced, and the next one is due in the fall.'
    ].join('\n')
  )

  chat.wait(1)
  tells('sample-m64', 'Correction', 'The next compressor service is due in the summer.')
  chat.say('A correction to the last message: the next compressor service is due in the summer.')

  const windowChat = ownChat('sample-juniper-window')
  const rentals = ownChat('sample-juniper-rentals')
  const basil: AgentMessageSender = {
    party: {
      address: `orca_session_id:${SAMPLE_OTHER_BOT.chatId}`,
      terminalHandle: null,
      orcaSessionId: testOrcaSessionId(SAMPLE_OTHER_BOT.chatId)
    },
    name: SAMPLE_OTHER_BOT.name,
    bot: true,
    relation: 'none',
    agent: 'claude'
  }

  chat.wait(20)
  chat.mail(
    {
      sender: windowChat,
      mail: mailFrom(windowChat, 'sample-m65', 'Window is set', 'The spring window is up.')
    },
    {
      sender: rentals,
      mail: mailFrom(rentals, 'sample-m66', 'Saturday is full', 'All 8 rentals are booked.')
    }
  )
  chat.say('The spring window is up, and all 8 rental bikes are booked for Saturday.')

  chat.wait(15)
  chat.mail(
    {
      sender: rentals,
      mail: mailFrom(rentals, 'sample-m67', 'One bike free', 'A Saturday booking was cancelled.')
    },
    {
      sender: windowChat,
      mail: mailFrom(windowChat, 'sample-m68', 'Lights', 'The window lights are on a timer now.')
    },
    {
      sender: basil,
      mail: mailFrom(basil, 'sample-m69', 'Newsletter', 'The March newsletter went out.')
    }
  )
  chat.say(
    [
      'Three short updates:',
      '',
      '- 1 rental bike is free again on Saturday',
      '- The window lights turn off at 22:00',
      '- The March newsletter went out'
    ].join('\n')
  )

  chat.wait(9)
  chat.person('Put a note on the door for Monday.', {
    typedBy: {
      by: 'device',
      deviceId: 'sample-laptop',
      account: 'Sample Owner',
      accountId: 'sample-owner',
      own: true,
      computer: 'Front desk computer'
    }
  })
  chat.tool('Write', { file_path: `${SAMPLE_FOLDER}/door-note.md` }, 'Saved')
  chat.say('The note is ready to print: “Closed Mondays. See you Tuesday from 9:00.”')
  chat.end()
  return { sessionId, items: chat.items, submissions: chat.submissions }
}
