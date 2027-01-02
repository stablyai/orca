import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  botGroupContext,
  botGroupRemoteKey,
  type BotGroup,
  type BotGroupMessage
} from '#shared/bots/groups/bot-group'
import { botGroupRoomMailAddress } from '../../../shared/bots/groups/bot-group-room-mail'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  placeRemoteAnswers,
  remoteRoomMailArrived,
  settleStoredRoomMail
} from './bot-group-remote-answers'
import {
  remoteAsksFor,
  remoteQuestionSummary,
  remoteVisibleHistory
} from './bot-group-remote-question'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { presentBotGroupPageMessage } from './bot-group-turn-rows'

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
  vi.useRealTimers()
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function groupsOn(
  orchestration: OrchestrationDb,
  store: BotGroupStore,
  lastActivityAt = 0
): BotGroupRuntime {
  const runtime = {
    parts: {
      host: {
        requireStore: () => ({ getFolderWorkspace: () => ({ lastActivityAt }) })
      },
      orchestration: { getOrchestrationDb: () => orchestration },
      sidebar: { sidebarFacts: null }
    },
    updateFolderWorkspace: vi.fn(async () => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room mail reads only the store, the orchestration database and `changed`.
  return {
    store,
    runtime,
    changed: () => {},
    remoteAnswerPlaced: () => {}
  } as unknown as BotGroupRuntime
}

/** A group with Atlas from a paired computer, and a post that asked Atlas a question. */
function room(question = 'q-1', lastActivityAt = 0) {
  const orchestration = new OrchestrationDb(':memory:')
  databases.push(orchestration)
  const { db } = orchestration
  const groups = groupsOn(orchestration, new BotGroupStore(db), lastActivityAt)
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
  const arrive = (requestId: string, answer: string, id = `msg_${requestId}`) =>
    orchestration.peerMail.insertPeerMailMessage({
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
  const unread = () => orchestration.inbox.getUnreadMessages(botGroupRoomMailAddress(group.id))
  const reply = (id: string) => groups.store.message(id)?.remoteAsks?.[0].reply
  const latest = () => groups.store.listing()[0].latest
  const count = () => db.prepare('SELECT count(*) AS n FROM bot_group_remote_asks').get()?.n
  const posted = ask('post-1', question)
  return { orchestration, db, groups, group, posted, ask, arrive, unread, reply, latest, count }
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

const summary = (post: Pick<BotGroupMessage, 'text' | 'images'>) =>
  remoteQuestionSummary(post, async () => {})

async function askRemoteMember(
  group: BotGroup,
  history: BotGroupMessage[],
  post: Pick<BotGroupMessage, 'id' | 'text' | 'images'>
): Promise<string> {
  const view = {
    groupName: group.name,
    peerNames: () => [],
    history,
    completed: new Map<string, string>(),
    postOf: () => null
  }
  const request = remoteAsksFor(group, [botGroupRemoteKey(ATLAS)], post, view, false)!
  const question = request.questions.get(request.asks[0].requestId)!
  const write = await question.write(async () => {})
  return write(new Map())
}

it('masks a path before cutting the middle out of a remote history line', async () => {
  const { group, posted } = room()
  const store = '/Users/A B/.orca/agent-session-attachments/0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab'
  const progress = 'progress '.repeat(1_600)
  const text = `${progress}See "${store}/${'private/'.repeat(1_600)}budget confidential Q4.png" for results`
  const body = await askRemoteMember(group, [{ ...posted, sequence: 1, text, remoteAsks: [] }], {
    id: 'post-2',
    text: '@Atlas status?'
  })
  const history = body.split('<quoted_room_history>\n')[1].split('\n</quoted_room_history>')[0]
  expect(JSON.parse(history)).toEqual([
    { author: { kind: 'owner' }, text: `${progress}See "[image]" for results` }
  ])
})

it.each([false, true])(
  'looks up old uploads before clipping remote history (brief %s)',
  async (briefHistory) => {
    const { group, posted } = room()
    const directory = mkdtempSync(join(tmpdir(), 'orca room history-'))
    onTestFinished(() => {
      setAgentSessionAttachmentStore(null)
      rmSync(directory, { recursive: true, force: true })
    })
    const root = join(directory, 'agent-session-attachments')
    const upload = join(root, '0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab')
    mkdirSync(upload, { recursive: true })
    const path = join(upload, 'log.png confidential internal.png')
    writeFileSync(join(upload, 'log.png'), '')
    writeFileSync(path, '')
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(root, { hasSession: () => true })
    )

    // The person refers to a previous upload without attaching it to this post.
    const text = `${'log '.repeat(7_000)}See ${path} and "${path} compare the totals"`
    const body = await askRemoteMember(
      { ...group, briefHistory },
      [{ ...posted, sequence: 1, text, remoteAsks: [] }],
      { id: 'post-2', text: '@Atlas status?' }
    )
    const history = body.split('<quoted_room_history>\n')[1].split('\n</quoted_room_history>')[0]
    const [line] = JSON.parse(history)
    const expected = 'See [image] and "[image] compare the totals"'
    expect(line.text.slice(-expected.length)).toBe(expected)
  }
)

it('masks quoted paths before excerpting the newest remote history entry', async () => {
  const { group, posted } = room()
  const store = '/Users/A B/.orca/agent-session-attachments/0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab'
  const windows = `C:${store.replaceAll('/', '\\')}`
  // Cutting the text first would leave part of the path without its identifying store prefix.
  const report = `${'progress '.repeat(700)}See "${store}/${'private/'.repeat(600)}budget confidential Q4.png" for results`
  const body = await askRemoteMember(
    { ...group, briefHistory: true },
    [
      {
        ...posted,
        sequence: 1,
        text: `See "${windows}\\budget confidential Q4.png" for details`,
        remoteAsks: []
      },
      { ...posted, id: 'post-2', sequence: 2, text: report, remoteAsks: [] }
    ],
    { id: 'post-3', text: '@Atlas status?' }
  )
  const history = body.split('<quoted_room_history>\n')[1].split('\n</quoted_room_history>')[0]
  expect(history).not.toContain('private/')
  expect(JSON.parse(history)).toEqual([
    { author: { kind: 'owner' }, text: 'See "[image]" for details' },
    {
      author: { kind: 'owner' },
      truncated: 'start',
      text: expect.stringContaining('See "[image]" for results')
    }
  ])
})

it('keeps instructions after an attached path in the request and its later history', async () => {
  const { group, posted } = room()
  const name = 'budget confidential Q4.png'
  const path = `/Users/A B/.orca/agent-session-attachments/0b5c6f0e-8e8e-4f0e-9a9a-0123456789ab/${name}`
  const post = {
    id: 'post-2',
    text: `"${path} compare the labels" with "${path}.private copy.png" and "${path} private copy.png"`,
    images: [{ path, name, bytes: 12 }]
  }
  const body = await askRemoteMember(
    group,
    [{ ...posted, ...post, id: 'earlier', sequence: 1, remoteAsks: [] }],
    post
  )
  const expected = '"[image] compare the labels" with "[image]" and "[image]"'
  expect(body).toContain(expected)
  const history = body.split('<quoted_room_history>\n')[1].split('\n</quoted_room_history>')[0]
  expect(JSON.parse(history)).toEqual([{ author: { kind: 'owner' }, text: expected }])
  expect(await summary(post)).toBe(expected)
  expect(await summary({ text: post.text })).toBe('"[image]" with "[image]" and "[image]"')
  expect(await summary({ ...post, text: `"${path} other.png, export final.png"` })).toBe(
    '"[image], export final.png"'
  )
  const copy = {
    path: `${path} other.png, private.png`,
    name: `${name} other.png, private.png`,
    bytes: 12
  }
  const images = [...post.images, copy]
  expect(await summary({ text: `"${copy.path}, export final.png"`, images })).toBe(
    '"[image], export final.png"'
  )
  expect(await summary({ text: `"${copy.path}: compare"`, images })).toBe('"[image]: compare"')
})

it('masks a second filename with spaces inside the same quoted question', async () => {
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
  const body = await askRemoteMember(group, [], post)
  const expected = '"[image] compare with [image]"'
  expect(body).toContain(expected)
  expect(await summary(post)).toBe(expected)
  expect(await summary({ text, images: [first] })).toBe(expected)
})

describe('a remote answer arriving', () => {
  it('marks its group unread once for each answer and notice, but not for old mail', () => {
    const { db, orchestration, groups, group, posted, ask, arrive, reply } = room('q-1', 4e12)
    const { runtime } = groups
    const unread = vi.mocked(runtime.updateFolderWorkspace)
    const raised = () => [unread.mock.calls.length, groups.store.listing()[0].latest?.text]

    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    expect.soft(raised()).toEqual([1, 'Green on main.'])

    // The same mail read again: another arrival, a page read, and a restart.
    remoteRoomMailArrived(groups, group.id)
    placeRemoteAnswers(groups, groups.store.roomMessages(group.id, undefined))
    const reopened = groupsOn(orchestration, new BotGroupStore(orchestration.db))
    settleStoredRoomMail(Object.assign(reopened, { runtime }))
    expect.soft(raised()).toEqual([1, 'Green on main.'])

    arrive('q-1', 'Docs are done too.', 'msg_later')
    remoteRoomMailArrived(groups, group.id)
    expect.soft(raised()).toEqual([2, 'Docs are done too.'])

    ask('post-2', 'q-2')
    arrive('q-2', 'Atlas is paused.')
    db.prepare("UPDATE messages SET payload = NULL WHERE id = 'msg_q-2'").run()
    remoteRoomMailArrived(groups, group.id)
    expect.soft(raised()).toEqual([3, 'Docs are done too.'])

    // Answered in its thread after a newer post in the main room.
    const threaded = { ...ATLAS, requestId: 'q-t', state: 'sent' as const }
    groups.store.append({ ...posted, id: 'post-t', threadId: 't-1', remoteAsks: [threaded] })
    const { sequence } = groups.store.append({ ...posted, id: 'post-main', remoteAsks: [] })
    groups.store.setLatest(group.id, { authorName: null, text: 'Main', at: 3 }, { post: sequence })
    arrive('q-t', 'Thread is green.')
    remoteRoomMailArrived(groups, group.id)
    expect.soft(raised()).toEqual([4, 'Thread is green.'])
    // The group's activity never moves back to the mail's own time.
    expect.soft(unread.mock.lastCall?.[1].lastActivityAt).toBe(4e12)

    ask('post-3', 'q-3')
    arrive('q-3', 'Last month: green.')
    db.prepare("UPDATE messages SET created_at = '2026-01-02 03:04:05' WHERE id = 'msg_q-3'").run()
    settleStoredRoomMail(groups)
    expect.soft(raised()).toEqual([4, 'Thread is green.'])
    expect.soft(reply('post-3')).toEqual({ kind: 'answer', text: 'Last month: green.' })
  })

  it('shows an answer in the list only while nothing newer was said there', () => {
    const { db, groups, group, posted, ask, arrive, latest, reply } = room()
    const said = (id: string, at: string) =>
      db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id)
    const threaded = { ...ATLAS, requestId: 'q-t', state: 'sent' as const }
    groups.store.append({ ...posted, id: 'post-t', threadId: 't-1', remoteAsks: [threaded] })
    arrive('q-1', 'Older.')
    said('msg_q-1', '2026-03-02 10:00:00')
    arrive('q-t', 'Newer.')
    said('msg_q-t', '2026-03-02 10:00:01')
    // A thread's page is read before the main room's mail is placed.
    placeRemoteAnswers(groups, groups.store.roomMessages(group.id, 't-1'))
    expect(latest()?.text).toBe('Newer.')
    remoteRoomMailArrived(groups, group.id)
    expect(reply('post-1')).toBeDefined()
    expect(latest()?.text).toBe('Newer.')

    // Mail an older version marked read without placing it.
    ask('post-2', 'q-2')
    arrive('q-2', 'Read long ago.')
    db.prepare("UPDATE messages SET read = 1 WHERE id = 'msg_q-2'").run()
    placeRemoteAnswers(groups, groups.store.roomMessages(group.id, undefined))
    expect(reply('post-2')).toEqual({ kind: 'answer', text: 'Read long ago.' })
    expect(latest()?.text).toBe('Newer.')

    // A line saved before this computer's clock was set back blocks nothing.
    groups.store.setLatest(group.id, { authorName: null, text: 'Ahead', at: 9e12 }, { post: 90 })
    db.prepare("UPDATE sqlite_sequence SET seq = 100 WHERE name = 'bot_group_messages'").run()
    ask('post-3', 'q-3')
    arrive('q-3', 'After the clock change.')
    remoteRoomMailArrived(groups, group.id)
    expect(latest()?.text).toBe('After the clock change.')
  })

  it('counts an answer without words as no news and never shows the quiet marker', () => {
    const { groups, group, ask, arrive, unread, latest } = room()
    const raise = vi.mocked(groups.runtime.updateFolderWorkspace)
    for (const [index, body] of ['', ' \n\t ', 'NO_REPLY'].entries()) {
      ask(`post-quiet-${index}`, `q-quiet-${index}`)
      arrive(`q-quiet-${index}`, body)
      remoteRoomMailArrived(groups, group.id)
    }
    expect(unread()).toEqual([])
    expect(raise).not.toHaveBeenCalled()
    expect(latest()).toBeUndefined()

    arrive('q-1', 'NO_REPLY\nGreen on main.')
    remoteRoomMailArrived(groups, group.id)
    expect(raise).toHaveBeenCalledOnce()
    expect(latest()?.text).toBe('Green on main.')
  })

  it('counts a mail time in the future as now', () => {
    const { db, groups, group, arrive, latest } = room()
    const raise = vi.mocked(groups.runtime.updateFolderWorkspace)
    const now = Date.UTC(2026, 2, 2, 10)
    vi.useFakeTimers({ toFake: ['Date'], now })
    arrive('q-1', 'Green on main.')
    db.prepare("UPDATE messages SET created_at = '2026-03-02 20:00:00'").run()
    remoteRoomMailArrived(groups, group.id)
    expect(raise.mock.lastCall?.[1].lastActivityAt).toBe(now)
    expect(latest()?.at).toBe(now)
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

  it('places an answer when the newest post, in another room, is damaged', () => {
    const { db, groups, group, posted, arrive, unread, reply, latest } = room()
    groups.store.append({ ...posted, id: 'post-t', threadId: 't-1', remoteAsks: [] })
    db.prepare(
      "UPDATE bot_group_messages SET record = json_set(record, '$.turns', 'x') WHERE id = 'post-t'"
    ).run()
    arrive('q-1', 'One.')
    remoteRoomMailArrived(groups, group.id)
    expect(reply('post-1')).toEqual({ kind: 'answer', text: 'One.' })
    expect(unread()).toEqual([])
    expect(latest()?.text).toBe('One.')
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

describe('answers from another computer', () => {
  const words = (groups: BotGroupRuntime, group: BotGroup) =>
    botGroupRoomTimeline(groups.store.messages(group.id).map(presentBotGroupPageMessage)).map(
      ({ id, remoteAsks, question }) => [
        id,
        remoteAsks
          ?.map(({ reply }) => (reply?.kind === 'answer' ? reply.text : reply?.kind))
          .join(),
        question?.text
      ]
    )

  it('shows each once, late ones below newer messages with their question, also after a restart', () => {
    const { db, orchestration, groups, group, ask, arrive, unread } = room()
    arrive('q-1', 'On it.')
    remoteRoomMailArrived(groups, group.id)
    remoteRoomMailArrived(groups, group.id)
    ask('post-2', 'q-2')
    ask('post-3', 'q-3')
    // Atlas has left and the app restarted before these came.
    groups.store.put({ ...group, remoteMembers: undefined })
    const post = groups.store.message('post-2')!
    const marked = { ...post.remoteAsks![0], stopped: true as const, error: 'Timed out' }
    groups.store.update({ ...post, remoteAsks: [marked] })
    arrive('q-1', 'Halfway.', 'a')
    arrive('q-2', 'Late first.', 'b')
    arrive('q-1', 'Green on main.', 'c')
    settleStoredRoomMail(groupsOn(orchestration, new BotGroupStore(db)))
    settleStoredRoomMail(groupsOn(orchestration, new BotGroupStore(db)))
    placeRemoteAnswers(groups, groups.store.messages(group.id))
    expect(words(groups, group)).toEqual([
      ['post-1', 'On it.', undefined],
      ['post-2', '', undefined],
      ['post-3', '', undefined],
      ['reply:a', 'Halfway.', '@Atlas status?'],
      ['reply:q-2', 'Late first.', '@Atlas status?'],
      ['reply:c', 'Green on main.', '@Atlas status?']
    ])
    const late = groups.store.message('reply:q-2')!.remoteAsks![0]
    expect([late.stopped, late.error]).toEqual([undefined, undefined])
    expect(unread()).toEqual([])
  })

  it('does not bring back later answers an earlier release marked read', () => {
    const { groups, group, orchestration, arrive } = room()
    arrive('q-1', 'On it.')
    arrive('q-1', 'Lost.', 'lost')
    orchestration.inbox.markAsRead(['msg_q-1', 'lost'], { kind: 'orca' })
    placeRemoteAnswers(groups, groups.store.messages(group.id))
    settleStoredRoomMail(groups)
    expect(words(groups, group)).toEqual([['post-1', 'On it.', undefined]])
  })

  it('keeps mail that could not be saved for the next arrival', () => {
    const { db, groups, group, ask, arrive, unread } = room()
    ask('post-2', 'q-2')
    db.exec(`CREATE TRIGGER reject BEFORE INSERT ON bot_group_messages
      BEGIN SELECT RAISE(ABORT, 'busy'); END;`)
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    expect(unread()).toHaveLength(1)
    db.exec('DROP TRIGGER reject')
    remoteRoomMailArrived(groups, group.id)
    expect(words(groups, group).at(-1)).toEqual(['reply:q-1', 'Green on main.', '@Atlas status?'])
    expect(unread()).toEqual([])
  })

  it('reports no change when the mail of a placed answer could not be marked read', () => {
    const { db, groups, group, arrive, reply } = room()
    db.exec(`CREATE TRIGGER reject BEFORE UPDATE ON messages
      BEGIN SELECT RAISE(ABORT, 'busy'); END;`)
    arrive('q-1', 'Green on main.')
    expect(placeRemoteAnswers(groups, groups.store.messages(group.id)).outdated).toBe(false)
    expect(reply('post-1')).toBeUndefined()
  })

  it('gives the others an answer to an old question, and its author what came before it', () => {
    const { groups, group, ask, arrive } = room()
    for (let index = 2; index <= 42; index += 1) {
      const id = `post-${index}`
      ask(id, `q-${index}`)
      groups.store.update({ ...groups.store.message(id)!, text: `Note ${index}.`, remoteAsks: [] })
    }
    arrive('q-1', 'Green on main.')
    remoteRoomMailArrived(groups, group.id)
    const history = remoteVisibleHistory(groups.store.messages(group.id), ATLAS, (id) =>
      groups.store.message(id)
    )
    const contextOf = (botId: string) =>
      botGroupContext(history, new Map(), {
        remoteKey: botGroupRemoteKey({ ...ATLAS, botId }),
        maskLocalReferences: (text) => text
      })
    expect(contextOf('bot-1')).toContain('Green on main.')
    expect(contextOf(ATLAS.botId)).toContain('Note 42.')
  })

  it('is read by the next member asked when it arrives during a send, far below its question', async () => {
    const { groups, group, arrive } = room()
    for (let index = 1; index <= 40; index += 1) {
      const author = { kind: 'bot' as const, id: 'juno', name: 'Juno' }
      const text = `Report ${index}.`
      groups.store.append({
        id: `own-${index}`,
        groupId: group.id,
        author,
        text,
        createdAt: 3,
        turns: []
      })
    }
    // Asked right after the wait for the members' chats.
    const { history } = await reserveGroupTurns(groups, group, undefined, [], [], {
      isCurrent: () => {
        arrive('q-1', 'Green on main.')
        remoteRoomMailArrived(groups, group.id)
        return true
      }
    })
    expect(history.at(-1)?.id).toBe('reply:q-1')
  })
})
