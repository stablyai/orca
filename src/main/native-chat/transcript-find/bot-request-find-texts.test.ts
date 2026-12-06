import { afterEach, expect, it } from 'vitest'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../../shared/agent-session/bot-request-mail.test-fixture'
import { findBotRequestsAsShown } from './bot-request-find-texts'
import { findInStructuredAgentSession } from './structured-agent-session-find'
import { findJournal } from './structured-agent-session-find.test-fixture'

const OTHER_CHAT = '33333333-3333-4333-8333-333333333333'

let journal: ReturnType<typeof findJournal>
afterEach(() => journal.db.close())

let chats = 0
/** A chat holding mail Orca delivered: requests to its own mailbox and a Run's, one Orca never
 *  admitted, and a person's message quoting the notes' words. */
function chatWithRequests() {
  journal = findJournal()
  const mail = (sequence: number, messageId: string, mailbox?: string) => {
    const message = botRequestMailFixture({ messageId, mailbox, delivered: 'rule' })
    const block = message.blocks[0]
    if (block?.type !== 'text') {
      throw new Error('fixture')
    }
    journal.say(sequence, 'user', block.text, undefined, message.from)
  }
  mail(1, 'msg_direct')
  mail(2, 'msg_run', 'run:run_docs')
  mail(3, 'msg_unknown')
  journal.say(4, 'user', 'Where does answerAppears come from?')
  const admitted = new Set(['msg_direct', 'msg_run'])
  // Each chat's Find keeps its own counts.
  chats += 1
  return (sessionId: string) => {
    const reads = findBotRequestsAsShown(journal.reads, sessionId, (id) => ({
      admitted: admitted.has(id),
      chatId: null
    }))
    return (input: Parameters<typeof findInStructuredAgentSession>[2]) =>
      findInStructuredAgentSession(reads, `${sessionId}:${chats}`, input)
  }
}

it('counts and moves through a confirmed request as the chat shows it, without the notes', async () => {
  const find = chatWithRequests()(BOT_REQUEST_FIXTURE_CHAT)
  // Words only in Orca's notes: the requests this chat confirms don't count them.
  const notes = await find({ query: 'answerAppears', range: { from: 1, to: 4 } })
  expect(notes.totalMatches).toBe(2)
  expect(notes.covered.map(({ itemId, count }) => [itemId, count])).toEqual([
    ['m1', 0],
    ['m2', 0],
    ['m3', 1],
    ['m4', 1]
  ])
  expect(notes.match?.itemId).toBe('m3')
  expect((await find({ query: 'answerAppears', index: 1 })).match?.itemId).toBe('m4')
  // The body counts in each, and moves through them in order.
  const body = await find({ query: 'tarball' })
  expect(body.totalMatches).toBe(3)
  expect((await find({ query: 'tarball', index: 1 })).match).toMatchObject({
    itemId: 'm2',
    occurrence: 0
  })
})

it('searches mail no chat confirms as it always has', async () => {
  const chat = chatWithRequests()
  // In another chat, mail Orca delivered to this chat's own mailbox keeps its notes; Orca delivers
  // a Run's mail only to the chats reading that Run's mailbox.
  const other = await chat(OTHER_CHAT)({ query: 'answerAppears', range: { from: 1, to: 4 } })
  expect(other.covered.map(({ itemId, count }) => [itemId, count])).toEqual([
    ['m1', 1],
    ['m2', 0],
    ['m3', 1],
    ['m4', 1]
  ])
  // Without the wrapper, every row is searched whole, as before.
  const whole = await findInStructuredAgentSession(journal.reads, `whole:${chats}`, {
    query: 'answerAppears'
  })
  expect(whole.totalMatches).toBe(4)
})

it("counts a request whole while its record can't be read, and as shown once it can", async () => {
  chatWithRequests()
  let unread = true
  const reads = findBotRequestsAsShown(journal.reads, BOT_REQUEST_FIXTURE_CHAT, (id) => {
    if (unread) {
      throw new Error('database is locked')
    }
    return { admitted: id !== 'msg_unknown', chatId: null }
  })
  // One Find cache across both searches, as one chat's Find keeps it.
  const find = (query: string) => findInStructuredAgentSession(reads, `unread:${chats}`, { query })
  // Unread, each request shows whole on its row, so Find counts its notes too.
  expect((await find('answerAppears')).totalMatches).toBe(4)
  unread = false
  // The next search reads the record again and counts only what the rows now show.
  expect((await find('answerAppears')).totalMatches).toBe(2)
  expect((await find('tarball')).totalMatches).toBe(3)
})
