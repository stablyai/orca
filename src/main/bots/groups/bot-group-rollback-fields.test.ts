import { afterEach, describe, expect, it } from 'vitest'
import {
  botGroupRemoteKey,
  type BotGroup,
  type BotGroupMessage
} from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '../../../shared/bots/groups/bot-group-room-mail'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { remoteRoomMailArrived } from './bot-group-remote-answers'
import { remoteAsksFor, remoteQuestionSummary } from './bot-group-remote-question'
import type { BotGroupRuntime } from './bot-group-runtime'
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
  const conversation = orchestration.peerMail.openHomePeerMailConversation({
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
    orchestration.peerMail.insertPeerMailMessage({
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
  const unread = () => orchestration.inbox.getUnreadMessages(botGroupRoomMailAddress(group.id))
  const reply = (id: string) => groups.store.message(id)?.remoteAsks?.[0].reply
  const count = () => db.prepare('SELECT count(*) AS n FROM bot_group_remote_asks').get()?.n
  const posted = ask('post-1', question)
  return { orchestration, db, groups, group, posted, ask, arrive, unread, reply, count }
}

describe('a rollback to a build that predates these fields', () => {
  it('keeps the history setting, roster, remote answers and images on an older write', () => {
    const { db, groups, group, posted, arrive } = room()
    groups.store.put({ ...group, briefHistory: true })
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
    ).run(group.id, strip(groupRecord.record, 'remoteMembers', 'briefHistory'))
    const record = db.prepare('SELECT record FROM bot_group_messages WHERE id = ?').get(posted.id)!
    db.prepare('UPDATE bot_group_messages SET record = ? WHERE id = ?').run(
      strip(record.record, 'remoteAsks', 'images'),
      posted.id
    )

    expect(groups.store.get(group.id).remoteMembers).toEqual([ATLAS])
    expect(groups.store.get(group.id).briefHistory).toBe(true)
    groups.store.put({ ...group, briefHistory: false })
    expect(groups.store.get(group.id).briefHistory).toBe(false)
    expect(groups.store.message(posted.id)).toEqual(answered)
    expect(answered.images).toEqual([image])
    expect(answered.remoteAsks![0].reply).toEqual({ kind: 'answer', text: 'Green on main.' })
  })
})

it('masks quoted paths before excerpting the newest remote history entry', () => {
  const { group, posted } = room()
  const store = '/Users/A B/.orca/agent-session-attachments/0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab'
  const windows = `C:${store.replaceAll('/', '\\')}`
  // Cutting the text first would leave part of the path without its identifying store prefix.
  const report = `${'progress '.repeat(700)}See @"${store}/${'private/'.repeat(600)}budget confidential Q4.png" for results`
  const request = remoteAsksFor(
    { ...group, briefHistory: true },
    [botGroupRemoteKey(ATLAS)],
    [
      {
        ...posted,
        sequence: 1,
        text: `See "${windows}\\budget confidential Q4.png" for details`,
        remoteAsks: []
      },
      { ...posted, id: 'post-2', sequence: 2, text: report, remoteAsks: [] }
    ],
    new Map(),
    { id: 'post-3', text: '@Atlas status?' },
    group.name,
    () => null
  )!
  const body = request.bodies.get(request.asks[0].requestId)!
  const history = body.split('<quoted_room_history>\n')[1].split('\n</quoted_room_history>')[0]
  expect(history).not.toContain('private/')
  expect(JSON.parse(history)).toEqual([
    { author: { kind: 'owner' }, text: 'See "[image]" for details' },
    {
      author: { kind: 'owner' },
      truncated: 'start',
      text: expect.stringContaining('See @"[image]" for results')
    }
  ])
})

it('keeps instructions after an attached path in the request and its later history', () => {
  const { group, posted } = room()
  const name = 'budget confidential Q4.png'
  const path = `/Users/A B/.orca/agent-session-attachments/0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab/${name}`
  const post = {
    id: 'post-2',
    text: `"${path} compare the labels" with "${path}.private copy.png" and "${path} private copy.png"`,
    images: [{ path, name, bytes: 12 }]
  }
  const request = remoteAsksFor(
    group,
    [botGroupRemoteKey(ATLAS)],
    [{ ...posted, ...post, id: 'earlier', sequence: 1, remoteAsks: [] }],
    new Map(),
    post,
    group.name,
    () => null
  )!
  const body = request.bodies.get(request.asks[0].requestId)!
  const expected = '"[image] compare the labels" with "[image]" and "[image]"'
  expect(body).toContain(expected)
  const history = body.split('<quoted_room_history>\n')[1].split('\n</quoted_room_history>')[0]
  expect(JSON.parse(history)).toEqual([{ author: { kind: 'owner' }, text: expected }])
  expect(remoteQuestionSummary(post)).toBe(expected)
  expect(remoteQuestionSummary({ text: post.text })).toBe('"[image]" with "[image]" and "[image]"')
  expect(remoteQuestionSummary({ ...post, text: `"${path} other.png, export final.png"` })).toBe(
    '"[image], export final.png"'
  )
  const copy = {
    path: `${path} other.png, private.png`,
    name: `${name} other.png, private.png`,
    bytes: 12
  }
  const images = [...post.images, copy]
  expect(remoteQuestionSummary({ text: `"${copy.path}, export final.png"`, images })).toBe(
    '"[image], export final.png"'
  )
  expect(remoteQuestionSummary({ text: `"${copy.path}: compare"`, images })).toBe(
    '"[image]: compare"'
  )
})

it('masks a second filename with spaces inside the same quoted question', () => {
  const { group } = room()
  const store = '/Users/A B/.orca/agent-session-attachments'
  const first = {
    path: `${store}/0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab/first.png`,
    name: 'first.png',
    bytes: 2
  }
  const name = 'budget confidential Q4.png'
  const second = { path: `${store}/533950b0-318b-410c-91ba-90afdefc6973/${name}`, name, bytes: 4 }
  const text = `"${first.path} compare with ${second.path}"`
  const post = { id: 'post-2', text, images: [first, second] }
  const request = remoteAsksFor(
    group,
    [botGroupRemoteKey(ATLAS)],
    [],
    new Map(),
    post,
    group.name,
    () => null
  )!
  const expected = '"[image] compare with [image]"'
  expect(request.bodies.get(request.asks[0].requestId)).toContain(expected)
  expect(remoteQuestionSummary(post)).toBe(expected)
  expect(remoteQuestionSummary({ text, images: [first] })).toBe(expected)
})

describe('a remote answer arriving', () => {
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
})
