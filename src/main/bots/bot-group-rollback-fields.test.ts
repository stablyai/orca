import { afterEach, describe, expect, it } from 'vitest'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { botGroupRoomMailAddress } from '../../shared/bots/bot-group-room-mail'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  collectRemoteAnswers,
  remoteRoomMailArrived,
  settleStoredRoomMail
} from './bot-group-remote-answers'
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
  const arrive = (requestId: string, answer: string) =>
    orchestration.insertPeerMailMessage({
      conversationId: conversation.conversation_id,
      remoteParty: 'orca_session_id:atlas',
      message: {
        id: `msg_${requestId}`,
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

describe('a remote member that answers one question more than once', () => {
  const MAX = 64_000
  const threads = (rig: ReturnType<typeof room>) => {
    let next = 0
    return (body: string, options: { requestId?: string; marked?: boolean; id?: string } = {}) => {
      const requestId = options.requestId ?? 'q-1'
      const id = options.id ?? `later_${next++}`
      rig.orchestration.insertPeerMailMessage({
        conversationId: rig.orchestration.openHomePeerMailConversation({
          environmentId: ATLAS.environmentId,
          peerFingerprint: 'fp-s',
          localParty: botGroupRoomMailAddress(rig.group.id),
          localPaneKey: null
        }).conversation_id,
        remoteParty: 'orca_session_id:atlas',
        message: {
          id,
          from: 'Atlas on Build Box',
          to: botGroupRoomMailAddress(rig.group.id),
          subject: 'Re: question',
          body,
          threadId: requestId,
          payload:
            options.marked === false
              ? JSON.stringify({ botRequestNotice: requestId })
              : JSON.stringify({ requestId, botAnswer: { answers: 'your question' } })
        }
      })
      return id
    }
  }
  const setUp = () => {
    const rig = room()
    return {
      ...rig,
      answer: threads(rig),
      arrived: () => remoteRoomMailArrived(rig.groups, rig.group.id)
    }
  }
  const text = (value: string) => ({ kind: 'answer', text: value })

  it('keeps every answer already waiting, on arrival, at startup and on a room read', () => {
    for (const collect of [
      (rig: ReturnType<typeof setUp>) => rig.arrived(),
      (rig: ReturnType<typeof setUp>) => settleStoredRoomMail(rig.groups),
      (rig: ReturnType<typeof setUp>) =>
        void collectRemoteAnswers(rig.groups, [rig.groups.store.message('post-1')!])
    ]) {
      const rig = setUp()
      rig.answer('Started.', { marked: false })
      rig.answer('One.')
      rig.answer('Two.')
      collect(rig)
      expect(rig.reply('post-1')).toEqual(text('One.\n\nTwo.'))
      expect(rig.unread()).toEqual([])
    }
  })

  it('adds a later answer once, after the ones shown, equal words included', () => {
    const { answer, arrived, reply, unread } = setUp()
    answer('Working on it.')
    arrived()
    answer('Done.')
    answer('Done.')
    arrived()
    arrived()
    expect(reply('post-1')).toEqual(text('Working on it.\n\nDone.\n\nDone.'))
    expect(unread()).toEqual([])
  })

  it('takes a notice only while no answer shows', () => {
    const { answer, arrived, reply } = setUp()
    answer('No reply.', { marked: false })
    arrived()
    expect(reply('post-1')).toEqual({ kind: 'notice' })
    answer('Here after all.')
    arrived()
    answer('No reply.', { marked: false })
    arrived()
    expect(reply('post-1')).toEqual(text('Here after all.'))
  })

  /** What each body query was asked for: a question's whole history, or new rows by id. */
  const watchReads = ({ orchestration }: ReturnType<typeof setUp>) => {
    const seen: { history: string[]; byId: string[][] } = { history: [], byId: [] }
    const history = orchestration.listBotGroupRemoteAnswerMessages.bind(orchestration)
    const byId = orchestration.listUnreadBotGroupRemoteAnswerMessages.bind(orchestration)
    orchestration.listBotGroupRemoteAnswerMessages = (address, environmentId, requestId) => {
      seen.history.push(requestId)
      return history(address, environmentId, requestId)
    }
    orchestration.listUnreadBotGroupRemoteAnswerMessages = (address, environmentId, ids) => {
      seen.byId.push([...ids])
      return byId(address, environmentId, ids)
    }
    return seen
  }

  it('reads each body once: all of a new ask’s mail, then only what arrives', () => {
    const rig = setUp()
    const seen = watchReads(rig)
    rig.answer('One.', { id: 'a1' })
    rig.answer('Two.', { id: 'a2' })
    rig.arrived()
    expect(seen).toEqual({ history: ['q-1'], byId: [] })
    rig.answer('Three.', { id: 'a3' })
    rig.arrived()
    expect(seen).toEqual({ history: ['q-1'], byId: [['a3']] })
    collectRemoteAnswers(rig.groups, [rig.groups.store.message('post-1')!])
    expect(seen).toEqual({ history: ['q-1'], byId: [['a3']] })
    expect(rig.reply('post-1')).toEqual(text('One.\n\nTwo.\n\nThree.'))
  })

  it('treats an answered ask, a new one and an untouched one on one post each its own way', () => {
    const rig = setUp()
    const ask = (requestId: string) => ({
      ...ATLAS,
      botId: requestId,
      requestId,
      state: 'sent' as const
    })
    rig.groups.store.append({
      id: 'post-3',
      groupId: rig.group.id,
      author: { kind: 'owner' },
      text: 'status?',
      createdAt: 3,
      turns: [],
      remoteAsks: [ask('q-a'), ask('q-b'), ask('q-c')]
    })
    rig.answer('A1', { requestId: 'q-a', id: 'a1' })
    rig.arrived()
    const seen = watchReads(rig)
    rig.answer('A2', { requestId: 'q-a', id: 'a2' })
    rig.answer('B1', { requestId: 'q-b', id: 'b1' })
    rig.answer('A3', { requestId: 'q-a', id: 'a3' })
    rig.arrived()
    expect(seen).toEqual({ history: ['q-b'], byId: [['a2', 'a3']] })
    expect(rig.groups.store.message('post-3')!.remoteAsks!.map((entry) => entry.reply)).toEqual([
      text('A1\n\nA2\n\nA3'),
      text('B1'),
      undefined
    ])
    expect(rig.unread()).toEqual([])
  })

  it('holds all of a question’s mail when its post cannot be read yet, and keeps its order', () => {
    const rig = setUp()
    rig.ask('post-2', 'q-2')
    rig.answer('One.')
    rig.arrived()
    const find = rig.groups.store.remoteAskMessage.bind(rig.groups.store)
    let failed = false
    rig.groups.store.remoteAskMessage = (requestId) => {
      if (requestId === 'q-1' && !failed) {
        failed = true
        throw new Error('busy')
      }
      return find(requestId)
    }
    rig.answer('Two.')
    rig.answer('Three.')
    rig.answer('Other.', { requestId: 'q-2' })
    rig.arrived()
    expect(rig.reply('post-1')).toEqual(text('One.'))
    expect(rig.reply('post-2')).toEqual(text('Other.'))
    expect(rig.unread()).toHaveLength(2)
    rig.arrived()
    expect(rig.reply('post-1')).toEqual(text('One.\n\nTwo.\n\nThree.'))
    expect(rig.unread()).toEqual([])
  })

  it('keeps the order of a backlog longer than one query', () => {
    const { orchestration, answer, arrived, reply } = setUp()
    answer('first')
    arrived()
    const discover = orchestration.listUnreadBotGroupRoomMail.bind(orchestration)
    orchestration.listUnreadBotGroupRoomMail = (address) => {
      const rows = discover(address)
      return [...rows.filter((_, i) => i % 2 === 1), ...rows.filter((_, i) => i % 2 === 0)]
    }
    const later = Array.from({ length: 1_100 }, (_, index) => {
      answer(`${index}`, { id: `row_${(index * 7_919) % 100_003}` })
      return `${index}`
    })
    arrived()
    expect(reply('post-1')).toEqual(text(['first', ...later].join('\n\n')))
  })

  it('stops at the saved limit, says so, and then only settles mail', () => {
    const { db, answer, arrived, reply, unread } = setUp()
    answer('x'.repeat(MAX))
    arrived()
    expect(reply('post-1')).toEqual(text('x'.repeat(MAX)))
    answer('more')
    arrived()
    expect(reply('post-1')).toEqual({ ...text('x'.repeat(MAX)), truncated: true })
    db.exec(`CREATE TRIGGER no_write BEFORE UPDATE ON bot_group_messages
      BEGIN SELECT RAISE(ABORT, 'rewritten'); END;`)
    answer('even more')
    arrived()
    expect(unread()).toEqual([])
  })

  it('never cuts an emoji in half at the limit', () => {
    const { answer, arrived, reply } = setUp()
    answer('x'.repeat(MAX - 3))
    arrived()
    answer('😀')
    arrived()
    expect(reply('post-1')).toEqual({ ...text(`${'x'.repeat(MAX - 3)}\n\n`), truncated: true })
  })

  it('rolls the post back when its mail cannot be marked read, and adds the answer once after', () => {
    const { db, answer, arrived, reply, unread } = setUp()
    answer('One.')
    arrived()
    db.exec(`CREATE TRIGGER no_read BEFORE UPDATE OF read ON messages
      BEGIN SELECT RAISE(ABORT, 'busy'); END;`)
    answer('Two.')
    arrived()
    expect(reply('post-1')).toEqual(text('One.'))
    expect(unread()).toHaveLength(1)
    db.exec('DROP TRIGGER no_read')
    arrived()
    expect(reply('post-1')).toEqual(text('One.\n\nTwo.'))
    expect(unread()).toEqual([])
  })

  it('leaves another member’s ask on the same post alone, and mail from another computer out', () => {
    const { orchestration, groups, group, answer, arrived } = setUp()
    groups.store.append({
      id: 'post-2',
      groupId: group.id,
      author: { kind: 'owner' },
      text: '@Atlas @Nova status?',
      createdAt: 3,
      turns: [],
      remoteAsks: [
        { ...ATLAS, requestId: 'q-a', state: 'sent' },
        { ...ATLAS, botId: 'bot-1', name: 'Nova', requestId: 'q-n', state: 'sent' }
      ]
    })
    answer('A1', { requestId: 'q-a' })
    arrived()
    answer('A2', { requestId: 'q-a' })
    orchestration.insertPeerMailMessage({
      conversationId: orchestration.openHomePeerMailConversation({
        environmentId: 'env-other',
        peerFingerprint: 'fp-other',
        localParty: botGroupRoomMailAddress(group.id),
        localPaneKey: null
      }).conversation_id,
      remoteParty: 'orca_session_id:other',
      message: {
        id: 'foreign',
        from: 'Other',
        to: botGroupRoomMailAddress(group.id),
        subject: 'Re: question',
        body: 'Not from Atlas.',
        threadId: 'q-a',
        payload: JSON.stringify({ requestId: 'q-a', botAnswer: { answers: 'your question' } })
      }
    })
    arrived()
    const asks = groups.store.message('post-2')!.remoteAsks!
    expect(asks[0].reply).toEqual(text('A1\n\nA2'))
    expect(asks[1]).toEqual({
      ...ATLAS,
      botId: 'bot-1',
      name: 'Nova',
      requestId: 'q-n',
      state: 'sent'
    })
  })
})
