import { afterEach, describe, expect, it } from 'vitest'
import {
  botGroupContext,
  botGroupRemoteKey,
  type BotGroup,
  type BotGroupMessage
} from '../../shared/bots/bot-group'
import { botGroupRoomMailAddress } from '../../shared/bots/bot-group-room-mail'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  collectRemoteAnswers,
  remoteRoomMailArrived,
  settleStoredRoomMail
} from './bot-group-remote-answers'
import { remoteVisibleHistory } from './bot-group-remote-question'
import type { BotGroupRuntime } from './bot-group-runtime'
import { assertNotBotGroupHomeFolderWorkspace } from './bot-group-home-migration'
import { BotGroupStore } from './bot-group-store'

// What keeps a group's paired roster, remote answers and image refs through a rollback, and how a
// remote answer's mail finds its post without reading the group's rooms.

const ATLAS = {
  environmentId: 'env-s',
  botId: 'bot-0',
  chatSessionId: '55555555-5555-4555-8555-555555555555',
  computer: 'Build Box',
  joinedAfter: 0,
  name: 'Atlas',
  avatar: null,
  agent: 'claude' as const
}

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function groupsOn(orchestration: OrchestrationDb, store: BotGroupStore): BotGroupRuntime {
  const runtime = { getOrchestrationDb: () => orchestration }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room mail reads only the store, the orchestration database and `changed`.
  return { store, runtime, changed: () => {} } as unknown as BotGroupRuntime
}

/** A group with Atlas from a paired computer, and a post that asked Atlas a question. */
function room(question = 'q-1') {
  const orchestration = new OrchestrationDb(':memory:')
  databases.push(orchestration)
  const { db } = orchestration
  const groups = groupsOn(orchestration, new BotGroupStore(db))
  const group: BotGroup = {
    id: 'group-1',
    name: 'Crew',
    hostId: 'local',
    revision: 1,
    folder: 'group-crew',
    folderWorkspaceId: 'home-1',
    createdAt: 1,
    members: [],
    remoteMembers: [ATLAS],
    replyMode: { kind: 'mentions' }
  }
  groups.store.put(group)
  const conversation = orchestration.openHomePeerMailConversation({
    environmentId: ATLAS.environmentId,
    peerFingerprint: 'fp-s',
    localParty: botGroupRoomMailAddress(group.id),
    localPaneKey: null
  })
  const ask = (id: string, requestId: string) => {
    const message: Omit<BotGroupMessage, 'sequence'> = {
      id,
      groupId: group.id,
      author: { kind: 'owner' },
      text: '@Atlas status?',
      createdAt: 2,
      turns: [],
      remoteAsks: [{ ...ATLAS, requestId, state: 'sent' }]
    }
    groups.store.append(message)
    return message
  }
  /** What the relay leaves here: the bot's answer, threaded on the question's id. */
  const arrive = (requestId: string, answer: string, id = `msg_${requestId}`) =>
    orchestration.insertPeerMailMessage({
      conversationId: conversation.conversation_id,
      remoteParty: 'orca_session_id:atlas',
      message: {
        id,
        from: 'Atlas on Build Box',
        to: botGroupRoomMailAddress(group.id),
        subject: 'Re: question',
        body: answer,
        threadId: requestId,
        payload: JSON.stringify({ requestId, botAnswer: { answers: 'your question' } })
      }
    })
  const unread = () => orchestration.getUnreadMessages(botGroupRoomMailAddress(group.id))
  const reply = (id: string) => groups.store.message(id)?.remoteAsks?.[0].reply
  const count = () => db.prepare('SELECT count(*) AS n FROM bot_group_remote_asks').get()?.n
  const posted = ask('post-1', question)
  return { orchestration, db, groups, group, posted, ask, arrive, unread, reply, count }
}

describe('a rollback to a build that predates these fields', () => {
  it('keeps the roster, remote answers and image refs an older build writes back without', () => {
    const { db, groups, group, posted, arrive } = room()
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    const image = { path: '/attachments/a.png', name: 'a.png', bytes: 3 }
    db.prepare(
      `UPDATE bot_group_messages SET record = json_set(record, '$.images', json(?)) WHERE id = ?`
    ).run(JSON.stringify([image]), posted.id)
    const answered = groups.store.message(posted.id)!

    // What an older build's edit, new thread or turn update writes: its own schema's keys only.
    const strip = (record: unknown, ...keys: string[]) => {
      const kept = JSON.parse(String(record))
      for (const key of keys) {
        delete kept[key]
      }
      return JSON.stringify(kept)
    }
    const groupRecord = db.prepare('SELECT record FROM bot_groups WHERE id = ?').get(group.id)!
    db.prepare(
      'INSERT INTO bot_groups(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record'
    ).run(group.id, strip(groupRecord.record, 'remoteMembers'))
    const record = db.prepare('SELECT record FROM bot_group_messages WHERE id = ?').get(posted.id)!
    db.prepare('UPDATE bot_group_messages SET record = ? WHERE id = ?').run(
      strip(record.record, 'remoteAsks', 'images'),
      posted.id
    )

    expect(groups.store.get(group.id).remoteMembers).toEqual([ATLAS])
    expect(groups.store.message(posted.id)).toEqual(answered)
    expect(answered.images).toEqual([image])
    expect(answered.remoteAsks![0].reply).toEqual({ kind: 'answer', text: 'Green on main.' })
  })

  it('still clears a roster removed on a build that knows it', () => {
    const { groups, group } = room()
    groups.store.put({ ...group, remoteMembers: undefined })
    expect(groups.store.get(group.id).remoteMembers).toBeUndefined()
  })
})

describe('a remote answer arriving', () => {
  it('joins the post it answers and settles its mail', () => {
    const { groups, group, arrive, unread, reply } = room()
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'Green on main.' })
    expect(unread()).toEqual([])
  })

  it('posts each later answer once, below what was written since, also after a restart', () => {
    const { db, orchestration, groups, group, ask, arrive, unread, reply } = room()
    const answers = () =>
      groups.store
        .messages(group.id)
        .map(({ id, remoteAsks }) => [id, remoteAsks?.[0].reply])
        .slice(1)
    arrive('q-1', 'On it.')
    arrive('q-1', 'Halfway.', 'later-1')
    remoteRoomMailArrived(groups, group.id)
    remoteRoomMailArrived(groups, group.id)
    ask('post-2', 'q-2')
    // The member has left and the app restarted before the result came.
    groups.store.put({ ...group, remoteMembers: undefined })
    arrive('q-1', 'Green on main.', 'later-2')
    settleStoredRoomMail(groupsOn(orchestration, new BotGroupStore(db)))
    settleStoredRoomMail(groupsOn(orchestration, new BotGroupStore(db)))
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'On it.' })
    expect(answers()).toEqual([
      ['remote:later-1', { kind: 'answer', text: 'Halfway.' }],
      ['post-2', undefined],
      ['remote:later-2', { kind: 'answer', text: 'Green on main.' }]
    ])
    expect(unread()).toEqual([])
    expect(groups.store.remoteAskMessage('q-1')?.id).toBe('post-1')
  })

  it('keeps a later answer for its arrival when a page read places the first one', () => {
    const { groups, group, arrive, unread } = room()
    arrive('q-1', 'On it.')
    arrive('q-1', 'Green on main.', 'later')
    collectRemoteAnswers(groups, groups.store.messages(group.id))
    expect(unread().map(({ id }) => id)).toEqual(['later'])
    remoteRoomMailArrived(groups, group.id)
    expect(groups.store.messages(group.id).map(({ id }) => id)).toEqual(['post-1', 'remote:later'])
  })

  it('does not bring back later answers an earlier build marked read', () => {
    const { groups, group, orchestration, arrive } = room()
    arrive('q-1', 'On it.')
    arrive('q-1', 'Lost.', 'lost')
    orchestration.markAsRead(['msg_q-1', 'lost'], { kind: 'orca' })
    collectRemoteAnswers(groups, groups.store.messages(group.id))
    settleStoredRoomMail(groups)
    remoteRoomMailArrived(groups, group.id)
    expect(groups.store.messages(group.id).map(({ id }) => id)).toEqual(['post-1'])
  })

  it('posts waiting later answers to several questions in arrival order, without old marks', () => {
    const { groups, group, ask, arrive } = room()
    ask('post-2', 'q-2')
    arrive('q-1', 'One.')
    arrive('q-2', 'Two.')
    remoteRoomMailArrived(groups, group.id)
    const post = groups.store.message('post-1')!
    const marked = { ...post.remoteAsks![0], stopped: true as const, error: 'Timed out' }
    groups.store.update({ ...post, remoteAsks: [marked] })
    arrive('q-1', 'One b.', 'a')
    arrive('q-2', 'Two b.', 'b')
    arrive('q-1', 'One c.', 'c')
    remoteRoomMailArrived(groups, group.id)
    const lines = groups.store.messages(group.id).slice(2)
    expect(lines.map(({ id }) => id)).toEqual(['remote:a', 'remote:b', 'remote:c'])
    expect(lines[0].remoteAsks![0]).not.toHaveProperty('stopped')
    expect(lines[0].remoteAsks![0]).not.toHaveProperty('error')
  })

  it('shows the others a later answer to an old question, and its author what came before it', () => {
    const { groups, group, ask, arrive } = room()
    arrive('q-1', 'On it.')
    remoteRoomMailArrived(groups, group.id)
    for (let index = 2; index <= 42; index += 1) {
      const id = `post-${index}`
      ask(id, `q-${index}`)
      groups.store.update({ ...groups.store.message(id)!, text: `Note ${index}.`, remoteAsks: [] })
    }
    arrive('q-1', 'Green on main.', 'later')
    remoteRoomMailArrived(groups, group.id)
    const history = remoteVisibleHistory(groups.store.messages(group.id), ATLAS)
    const contextOf = (botId: string) =>
      botGroupContext(history, new Map(), { remoteKey: botGroupRemoteKey({ ...ATLAS, botId }) })
    expect(contextOf('bot-1')).toContain('Green on main.')
    expect(contextOf(ATLAS.botId)).toContain('Note 42.')
  })

  it('gives a member an answer that arrived while its room was being read', () => {
    const { groups, group, arrive } = room()
    const read = groups.store.messages(group.id)
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    expect(collectRemoteAnswers(groups, read)[0].remoteAsks![0].reply).toEqual({
      kind: 'answer',
      text: 'Green on main.'
    })
  })

  it('indexes questions asked before the index existed, past damaged posts', () => {
    const { db, orchestration, group, arrive, reply } = room()
    db.prepare('INSERT INTO bot_group_messages(id, group_id, record) VALUES (?, ?, ?)').run(
      'damaged',
      'other-group',
      JSON.stringify({ remoteAsks: ['str', 7, null] })
    )
    db.exec('DROP TABLE bot_group_remote_asks; DROP TABLE bot_group_remote_asks_scanned')
    const groups = groupsOn(orchestration, new BotGroupStore(db))
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'Green on main.' })
  })

  it('reads at startup only the posts added since the last pass', () => {
    const { db, groups } = room()
    new BotGroupStore(db)
    db.exec('DELETE FROM bot_group_remote_asks')
    new BotGroupStore(db)
    expect(groups.store.remoteAskMessage('q-1')).toBeNull()
  })

  it('places at startup an answer that came while a build that skips the index ran', () => {
    const { db, orchestration, arrive, unread, reply } = room()
    db.exec('DELETE FROM bot_group_remote_asks')
    db.prepare('UPDATE bot_group_remote_asks_scanned SET sequence = 0').run()
    arrive('q-1', 'Green on main.')
    settleStoredRoomMail(groupsOn(orchestration, new BotGroupStore(db)))
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'Green on main.' })
    expect(unread()).toEqual([])
  })

  it('settles mail no post takes, and a deleted group’s mail without lookups', () => {
    const { groups, group, arrive, unread, reply } = room()
    arrive('question-from-elsewhere', 'Not yours.')
    remoteRoomMailArrived(groups, group.id)
    expect(unread()).toEqual([])
    arrive('q-1', 'Green on main.')
    groups.store.deleteGroup(group.id)
    remoteRoomMailArrived(groups, group.id)
    expect(unread()).toEqual([])
    expect(reply('post-1')).toBeUndefined()
  })

  it('places the other answers when one post is damaged', () => {
    const { db, groups, group, ask, arrive, unread, reply } = room()
    ask('post-2', 'q-2')
    db.prepare(
      "UPDATE bot_group_messages SET record = json_set(record, '$.turns', 'x') WHERE id = ?"
    ).run('post-1')
    arrive('q-1', 'One.')
    arrive('q-2', 'Two.')
    remoteRoomMailArrived(groups, group.id)
    expect(reply('post-2')).toEqual({ kind: 'answer', text: 'Two.' })
    expect(unread()).toEqual([])
  })

  it('keeps mail unread when its post could not be written, for the next arrival', () => {
    const { db, groups, group, arrive, unread, reply } = room()
    db.exec(`CREATE TRIGGER reject_post BEFORE UPDATE ON bot_group_messages
      BEGIN SELECT RAISE(ABORT, 'busy'); END;`)
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    expect(unread()).toHaveLength(1)
    db.exec('DROP TRIGGER reject_post')
    remoteRoomMailArrived(groups, group.id)
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'Green on main.' })
    expect(unread()).toEqual([])
  })

  it('keeps unplaced mail for the next start when this one could not index', () => {
    const { db, orchestration, arrive, unread, reply } = room()
    db.exec('DELETE FROM bot_group_remote_asks')
    db.prepare('UPDATE bot_group_remote_asks_scanned SET sequence = 0').run()
    arrive('q-1', 'Green on main.')
    db.exec(`CREATE TRIGGER fail_marker BEFORE INSERT ON bot_group_remote_asks_scanned
      BEGIN SELECT RAISE(ABORT, 'disk'); END;`)
    const failed = new BotGroupStore(db)
    expect(failed.remoteAsksIndexed).toBe(false)
    settleStoredRoomMail(groupsOn(orchestration, failed))
    expect(unread()).toHaveLength(1)
    db.exec('DROP TRIGGER fail_marker')
    settleStoredRoomMail(groupsOn(orchestration, new BotGroupStore(db)))
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'Green on main.' })
    expect(unread()).toEqual([])
  })

  it('drops the index rows of deleted posts, also those deleted before it did', () => {
    const { db, groups, ask, count } = room()
    db.exec('DROP TRIGGER bot_group_messages_drop_remote_asks')
    db.prepare('DELETE FROM bot_group_messages WHERE id = ?').run('post-1')
    expect(count()).toBe(1)
    new BotGroupStore(db)
    expect(count()).toBe(0)
    ask('post-2', 'q-2')
    db.prepare('DELETE FROM bot_group_messages WHERE id = ?').run('post-2')
    expect(groups.store.remoteAskMessage('q-2')).toBeNull()
    expect(count()).toBe(0)
  })
})

it('protects uncertain homes without blocking unrelated deletions for a damaged revision', () => {
  const { orchestration, group, groups, db } = room()
  const sessionId = 'bot-group-member-lead'
  groups.store.put({ ...group, members: [{ botId: 'lead', sessionId }] })
  const guard = (id: string) =>
    assertNotBotGroupHomeFolderWorkspace({ getExistingOrchestrationDb: () => orchestration }, id)
  const damage = db.prepare("INSERT OR REPLACE INTO bot_groups VALUES ('broken', ?)")
  damage.run(JSON.stringify({ ...group, id: 'broken', revision: 0, folderWorkspaceId: 'other' }))
  expect(groups.store.listing().map(({ id }) => id)).toEqual(['group-1'])
  expect(groups.store.memberOf(sessionId)?.group.id).toBe('group-1')
  expect(() => guard('ordinary')).not.toThrow()
  expect(() => guard('other')).toThrow()
  expect(() => guard('home-1')).toThrow()
  damage.run('{')
  expect(() => guard('ordinary')).toThrow()
})

it('discards malformed preview order without poisoning the next reply or pinning the room', () => {
  const { groups, group, db } = room()
  db.prepare('INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?)').run(
    group.id,
    '{"sequence":1,"tie":9007199254740990}'
  )
  db.exec(`INSERT INTO bot_group_reply_intents VALUES
    (9007199254740992, 'lead', 'early', 'group-1', NULL, 1, 1)`)
  const reopened = new BotGroupStore(db)
  for (const turnId of ['first', 'second', 'third']) {
    reopened.reserveReplyIntent({
      sessionId: 'lead',
      turnId,
      groupId: group.id,
      threadId: undefined,
      after: 1,
      reply: reopened.reserveReplyOrder(),
      endedAt: 1
    })
  }
  expect(new BotGroupStore(db).pendingReplyIntents(0).map((row) => row.turnId)).toEqual([
    'early',
    'first',
    'second',
    'third'
  ])
  const latest = { authorName: null, text: 'Newer post', at: 40 }
  expect(groups.store.setLatest(group.id, latest, { after: 1, reply: 40 })).toBe(true)
  db.prepare('UPDATE bot_group_sidebar SET latest = ?').run('{"sequence":"1","tie":"bad"}')
  expect(groups.store.setLatest(group.id, latest, { post: 2 })).toBe(true)
  expect(groups.store.setLatest(group.id, { ...latest, text: 'Late' }, { post: 1 })).toBe(false)
  expect(groups.store.listing()[0].latest).toEqual(latest)
})
