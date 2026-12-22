import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { BotItemEvent } from '../../shared/bots/bot-items'
import { botItemCommentMail, onBotItemMail } from './bot-item-comment-mail'

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const comment = (id: string, at: number): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Keep it.' },
  at
})

let db: OrchestrationDb
let stop = () => {}
afterEach(() => {
  stop()
  db.close()
})

function mailed(to = `orca_session_id:${HOME}`): void {
  db = new OrchestrationDb(':memory:')
  db.insertMessage({
    id: 'msg_item_e7',
    from: 'orca:items',
    to,
    type: 'status',
    subject: 'Comment',
    body: 'Keep it.',
    payload: JSON.stringify({
      botItems: [{ uid: 'uid-1', number: 1, eventId: 'e7', kind: 'commented' }],
      itemOwner: { botId: 'helper', name: 'Release helper' }
    }),
    orcaAuthored: 'item-mail'
  })
}

/** A chat whose running reply began at `startedAt`. */
function replying(startedAt: number) {
  const body = { kind: 'turn', turnId: 't', state: 'running', startedAt }
  const activeTurn = { item: { itemId: 't', observedAt: startedAt, body } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the running turn is read.
  return { publishedWork: () => ({ activeTurn }) } as unknown as StructuredAgentSessionHost
}

it('names the running reply the comment joined, and never one begun after it', () => {
  mailed()
  const sent = [comment('e7', 5_000)]
  const to = { eventId: 'e7', sessionId: HOME }
  expect(botItemCommentMail(sent, db, replying(1_000))).toEqual(to)
  db.markAsRead(['msg_item_e7'], { kind: 'session', sessionId: HOME })
  expect(botItemCommentMail(sent, db, replying(1_000))).toEqual({
    ...to,
    read: true,
    turnAt: 1_000
  })
  expect(botItemCommentMail(sent, db, replying(9_000))).toEqual({ ...to, read: true })
  // Orca restarted: no chat is loaded.
  expect(botItemCommentMail(sent, db, null)).toEqual({ ...to, read: true })
})

it('knows nothing of a comment not mailed yet, or mailed to a terminal', () => {
  mailed('term_1')
  expect(botItemCommentMail([comment('e7', 5_000)], db, replying(1_000))).toBeUndefined()
  expect(botItemCommentMail([comment('e8', 5_000)], db, replying(1_000))).toBeUndefined()
})

it('tells the open item once its chat reads the comment, and nothing for other mail', async () => {
  mailed()
  db.insertMessage({ id: 'msg_other', from: 'a', to: 'b', subject: 's', body: 'b' })
  const changed = vi.fn()
  stop = onBotItemMail(() => db, changed)
  db.markAsRead(['msg_other'], { kind: 'session', sessionId: HOME })
  await Promise.resolve()
  expect(changed).not.toHaveBeenCalled()
  db.markAsRead(['msg_item_e7'], { kind: 'session', sessionId: HOME })
  await Promise.resolve()
  expect(changed.mock.calls).toEqual([
    [{ botIds: ['helper'], kinds: ['items'], itemUids: { helper: ['uid-1'] } }]
  ])
})
