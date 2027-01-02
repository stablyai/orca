import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { GroupJournal } from '#shared/bots/groups/bot-group-turn-takeovers'
import { AGENT_SESSION_ATTACHMENT_CHUNK_BYTES } from '#shared/agent-session/agent-session-attachments'
import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import { botGroupRemoteAskLines } from '#shared/bots/groups/bot-group-remote-ask-lines'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { clearHostQuitPending, markHostQuitPending } from '../../host/host-shutdown-state'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { remoteRoomMailArrived } from './bot-group-remote-answers'
import { runtimeBotGroups } from './bot-group-runtime'
import { botGroupRoomMailAddress } from '#shared/bots/groups/bot-group-room-mail'
import {
  ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { groupTurnSnapshot as snapshot } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() =>
  vi.fn(async (): Promise<{ snapshot: GroupJournal }> => ({
    snapshot: { items: [], submissions: [] }
  }))
)
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent })
  })
}))

const SESSION = 'bot-group-member-scout'
const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

function room() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-final-reply-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const bots = [
    { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude', hostId: 'local', paused: false },
    { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude', hostId: 'local', paused: false },
    { id: 'bot-2', name: 'Eve', avatar: null, agent: 'claude', hostId: 'local', paused: false }
  ]
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: {
          departures: NO_MOVING_BOTS,
          assertEnabled: () => {},
          enabled: () => true,
          list: () => bots
        }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement and history only use these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  const groupId = 'room-1'
  store.put({
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' },
      { botId: 'bot-2', sessionId: 'bot-group-member-eve' }
    ],
    replyMode: { kind: 'all' }
  })
  const append = (id: string) =>
    store.append({
      id,
      groupId,
      author: { kind: 'owner' },
      text: 'Check the item',
      createdAt: 0,
      turns: [{ ...TURN, operationId: id }]
    })
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(groups.runtime)
  }
  return { groups, store, groupId, bots, append, restart }
}

it('replays an ordinary reply below what came since and hands it off once on veto', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say('@Bob finish')) })
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'original', after: 1 }])
  expect(store.message('original')?.turns[0].reply).toBeUndefined()
  const later = store.append({
    id: 'later',
    groupId,
    author: { kind: 'owner' },
    text: 'Newer post',
    createdAt: 30,
    turns: []
  })
  store.setLatest(groupId, { authorName: null, text: later.text, at: 30 }, { post: later.sequence })
  clearHostQuitPending()
  await vi.waitFor(() => {
    expect(store.message('reply:original')?.turns[0].handedOff).toEqual(['bot-1'])
    expect(groups.deliveries.size).toBe(0)
  })
  expect(store.messages(groupId).filter((line) => line.mentioned)).toHaveLength(1)
  expect(store.listing()[0].latest?.text).toBe('@Bob finish')
})

it('hands off to a name in the link text but not to names in link targets', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  const reply = '[@Eve][@Bob] check [this build](@Bob).\n\n[@Bob]: https://example.org/release'
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say(reply)) })
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  expect(store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-2'
  ])
})

it('recovers a completed owner turn and both peer handoffs once after restart', async () => {
  const { groups, groupId, append, restart } = room()
  append('original')
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  const restored = restart()
  clearHostQuitPending()
  onTestFinished(() => {
    journal.mockReset()
  })
  journal.mockResolvedValue({
    snapshot: snapshot('original', 'success', say('@Bob @Eve finish'))
  })
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  expect(restored.store.listing()[0].latest?.text).toBe('@Bob @Eve finish')
  expect(restored.store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-1',
    'handoff:original:bot-2'
  ])
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('keeps a recovered mention replayable if ownership ends while the room queue is held', async () => {
  const { groups, store, groupId, append } = room()
  const root = append('original')
  store.update({ ...root, turns: [{ ...root.turns[0], reply: 'Started' }] })
  store.append({
    id: 'mail:report',
    groupId,
    rootRequestId: root.id,
    rootSequence: root.sequence,
    author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
    text: 'Worker done',
    createdAt: 5,
    mailFollowUp: true,
    turns: [{ ...TURN, operationId: 'report', mailbox: true, placed: true }]
  })
  const end = { snapshot: snapshot('report', 'success', say('@Bob finish')) }
  journal.mockResolvedValue(end)
  onTestFinished(() => {
    journal.mockReset()
  })
  const lock = Promise.withResolvers<void>()
  groups.queues.set(groupId, lock.promise)
  let current = true
  const recovery = resumeBotGroupReplies(groups, () => current)
  await vi.waitFor(() => expect(groups.queues.get(groupId)).not.toBe(lock.promise))
  current = false
  lock.resolve()
  await recovery
  expect(store.message('mail:report')?.turns[0].handedOff).toBeUndefined()
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'report' }])
  await resumeBotGroupReplies(groups, () => true)
  expect(store.message('mail:report')?.turns[0].handedOff).toEqual(['bot-1'])
  expect(store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
})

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
const ATLAS_KEY = 'remote:env-s:bot-0'
const STORED = '/home/box/agent-session-attachments/11111111-1111-4111-8111-111111111111/plan.pdf'

type PeerCall = {
  name: string
  messageId: string
  to: string
  body: string
  uploadId?: string
  offset?: number
}

/** The room with Atlas on a paired computer, whose calls are recorded and answered here. */
function pairedRoom() {
  const { groups, store, groupId, bots, restart } = room()
  const delivered: PeerCall[] = []
  const uploaded: string[] = []
  const uploadCalls: {
    method: string
    uploadId?: string
    offset?: number
    signal?: AbortSignal
  }[] = []
  const reached = vi.fn()
  const uploading = vi.fn()
  const appending = vi.fn<(signal?: AbortSignal) => Promise<void> | void>()
  let uploads = 0
  Object.assign(groups.runtime.parts, {
    host: {
      readMachineName: () => 'Studio',
      requireStore: () => ({ getFolderWorkspace: () => ({ lastActivityAt: 0 }) })
    },
    mail: { ensureOrchestrationPeerMailRelay: () => {} },
    chatHost: { ensureStructuredAgentSessionHost: async () => {} },
    sidebar: { sidebarFacts: null }
  })
  Object.assign(groups.runtime, { updateFolderWorkspace: async () => {} })
  Object.assign(groups.runtime.parts.orchestration, {
    resolveOrchestrationWorkerServer: async () => ({
      environmentId: 'env-s',
      name: 'Build Box',
      pairingRevision: 1,
      peerFingerprint: 'fp-s'
    }),
    callOrchestrationWorkerServer: async (
      _environment: string,
      method: string,
      params: PeerCall,
      _timeoutMs?: number,
      _envelope?: unknown,
      internal?: { signal?: AbortSignal }
    ) => {
      if (method.startsWith('agentSessionAttachment.')) {
        uploadCalls.push({
          method: method.slice('agentSessionAttachment.'.length),
          uploadId: params.uploadId,
          offset: params.offset,
          signal: internal?.signal
        })
      }
      if (method.endsWith('uploadStart')) {
        uploaded.push(params.name)
        await uploading()
        return { uploadId: `up-${++uploads}` }
      }
      if (method.endsWith('uploadAppend')) {
        await appending(internal?.signal)
      }
      if (method === 'status.get') {
        await reached()
        return {
          capabilities: [
            ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY,
            ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY
          ]
        }
      }
      if (method === 'orchestration.peerMailDeliver') {
        delivered.push(params)
      }
      return method.endsWith('uploadCommit') ? { path: STORED } : {}
    }
  })
  store.put({ ...store.get(groupId), remoteMembers: [ATLAS] })
  let mails = 0
  const answer = (requestId: string, body: string) => {
    const orchestration = groups.runtime.parts.orchestration.getOrchestrationDb()
    const conversation = orchestration.peerMail.openHomePeerMailConversation({
      environmentId: 'env-s',
      peerFingerprint: 'fp-s',
      localParty: botGroupRoomMailAddress(groupId),
      localPaneKey: null
    })
    orchestration.peerMail.insertPeerMailMessage({
      conversationId: conversation.conversation_id,
      remoteParty: 'orca_session_id:atlas',
      message: {
        id: `msg_answer_${++mails}`,
        from: 'Atlas on Build Box',
        to: botGroupRoomMailAddress(groupId),
        subject: 'Re: question',
        body,
        threadId: requestId,
        payload: JSON.stringify({ requestId, botAnswer: { answers: 'your question' } })
      }
    })
    remoteRoomMailArrived(groups, groupId)
  }
  const askAtlas = (requestId: string) =>
    store.append({
      id: 'original',
      groupId,
      author: { kind: 'owner' },
      text: 'Ship it',
      createdAt: 0,
      turns: [],
      remoteAsks: [{ ...ATLAS, requestId, state: 'sent' }]
    })
  const handOffs = (target = groups) =>
    target.store.messages(groupId).flatMap((line) => (line.mentioned ? [line.text] : []))
  const settled = (target = groups) =>
    vi.waitFor(() => expect([target.queues.size, target.deliveries.size]).toEqual([0, 0]))
  return {
    groups,
    store,
    groupId,
    bots,
    restart,
    askAtlas,
    delivered,
    uploaded,
    uploadCalls,
    reached,
    uploading,
    appending,
    answer,
    handOffs,
    settled
  }
}

it('hands a turn to and from a member on another computer once, until the room is stopped', async () => {
  const { groups, store, groupId, delivered, answer, handOffs, settled } = pairedRoom()
  await resumeBotGroupReplies(groups, () => true)
  store.append({
    id: 'original',
    groupId,
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: [{ ...TURN, operationId: 'original' }],
    remoteAsks: []
  })
  const end = { snapshot: snapshot('original', 'success', say('@Atlas run the build')) }
  journal.mockResolvedValueOnce(end).mockResolvedValueOnce(end)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  await vi.waitFor(() => expect(delivered).toHaveLength(1))
  expect(delivered[0].to).toBe('bot:bot-0')
  expect(delivered[0].body).toContain(
    '{"author":{"kind":"bot","id":"bot-0","name":"Scout"},"text":"@Atlas run the build"}'
  )
  const { messageId } = delivered[0]
  expect(store.message(`handoff:original:${ATLAS_KEY}`)?.remoteAsks?.[0].requestId).toBe(messageId)

  answer(messageId, '@Bob the build is green')
  remoteRoomMailArrived(groups, groupId)
  await settled()
  expect(handOffs()).toEqual(['Scout asked Atlas', 'Atlas asked Bob'])

  const group = store.get(groupId)
  const members = group.members.map((member) => ({ ...member, stoppedThroughSequence: 99 }))
  store.put({ ...group, members })
  answer(messageId, '@Eve one more thing')
  await settled()
  expect(handOffs()).toEqual(['Scout asked Atlas', 'Atlas asked Bob'])
})

it('sends a member on another computer its own copy of a file, never a path on this one', async () => {
  const { groups, store, groupId, delivered, uploaded } = pairedRoom()
  const directory = mkdtempSync(join(tmpdir(), 'orca room file-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const plan = join(directory, 'plan.pdf')
  writeFileSync(plan, 'plan')
  const post = (messageId: string, local: boolean) =>
    groups.send(
      {
        groupId,
        messageId,
        revision: store.get(groupId).revision,
        text: `@Atlas read @"${plan}" and @/gone/notes.txt, please`
      },
      { local }
    )
  await post('from-here', true)
  await vi.waitFor(() => expect(delivered).toHaveLength(1))
  expect(delivered[0].body).toContain(`@Atlas read @${STORED} and notes.txt, please`)
  expect(delivered[0].body).toContain("weren't sent to you: notes.txt")
  await post('from-a-phone', false)
  await vi.waitFor(() => expect(delivered).toHaveLength(2))
  expect(delivered[1].body).toContain('@Atlas read plan.pdf and notes.txt, please')
  expect(uploaded).toEqual(['plan.pdf'])
  for (const { body } of delivered) {
    expect(body).not.toContain(directory)
    expect(body).not.toContain('/gone')
  }
})

it('sends nothing to a member on another computer stopped while that computer is reached', async () => {
  const { groups, store, groupId, delivered, uploaded, reached } = pairedRoom()
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-file-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const plan = join(directory, 'plan.pdf')
  writeFileSync(plan, 'plan')
  const text = `@Atlas deploy ${formatNativeChatFileReference(plan)}`
  reached.mockImplementationOnce(async () => {
    for (let index = 0; index < 40; index += 1) {
      const author = { kind: 'owner' as const }
      store.append({ id: `newer-${index}`, groupId, author, text: 'Note', createdAt: 1, turns: [] })
    }
    // The members' own chats, which this host has no cancel for, are stopped after the asks.
    await groups.stop(groupId).catch(() => undefined)
  })
  await groups.send(
    { groupId, messageId: 'post', revision: store.get(groupId).revision, text },
    { local: true }
  )
  await vi.waitFor(() => expect(store.message('post')?.remoteAsks?.[0].state).toBe('failed'))
  const stopped = store.message('post')?.remoteAsks?.[0]
  if (!stopped) {
    throw new Error('expected stopped remote ask')
  }
  expect(stopped).toMatchObject({ state: 'failed', stopped: true })
  expect([stopped.error, uploaded, delivered]).toEqual([undefined, [], []])

  reached.mockImplementationOnce(async () => {
    await groups.stop(groupId).catch(() => undefined)
    throw new Error('offline')
  })
  await groups.send(
    { groupId, messageId: 'refused', revision: store.get(groupId).revision, text },
    { local: true }
  )
  await vi.waitFor(() => expect(store.message('refused')?.remoteAsks?.[0].state).toBe('failed'))
  const lateRefusal = store.message('refused')?.remoteAsks?.[0]
  expect(lateRefusal).toMatchObject({ state: 'failed', stopped: true })
  expect([lateRefusal?.error, lateRefusal?.failure, uploaded]).toEqual([undefined, undefined, []])

  const t = (key: string) => key
  const stoppedLine = botGroupRemoteAskLines(stopped, t)
  const failedLine = botGroupRemoteAskLines(
    { ...ATLAS, requestId: 'q-err', state: 'failed', stopped: true, error: 'Offline' },
    t
  )
  const sentStoppedLine = botGroupRemoteAskLines(
    { ...ATLAS, requestId: 'q-sent', state: 'sent', stopped: true },
    t
  )
  const unknownLine = botGroupRemoteAskLines(
    { ...ATLAS, requestId: 'q-unk', state: 'unknown', stopped: true, error: 'Timed out' },
    t
  )
  expect(stoppedLine).toMatchObject({
    problem: false,
    detail: null,
    status: sentStoppedLine.status
  })
  expect(stoppedLine.status).not.toBe(failedLine.status)
  expect([failedLine.problem, Boolean(failedLine.detail)]).toEqual([true, true])
  expect([sentStoppedLine.problem, Boolean(sentStoppedLine.detail)]).toEqual([false, true])
  expect([unknownLine.problem, Boolean(unknownLine.detail)]).toEqual([true, true])
})

it('aborts an in-flight file copy on stop without interrupting a sibling remote member', async () => {
  const { groups, store, groupId, delivered, uploaded, uploadCalls, appending } = pairedRoom()
  const nova = {
    ...ATLAS,
    botId: 'bot-1',
    chatSessionId: '66666666-6666-4666-8666-666666666666',
    name: 'Nova'
  }
  store.put({ ...store.get(groupId), remoteMembers: [ATLAS, nova] })
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-file-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const big = join(directory, 'big.bin')
  const second = join(directory, 'second.pdf')
  writeFileSync(big, Buffer.alloc(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES + 16, 1))
  writeFileSync(second, 'second')

  let atlasSignal: AbortSignal | undefined
  appending.mockImplementationOnce(async (signal) => {
    atlasSignal = signal
    await groups.stop(groupId, ATLAS_KEY).catch(() => undefined)
    signal?.throwIfAborted()
  })

  const text = `@Atlas @Nova check ${formatNativeChatFileReference(big)} and ${formatNativeChatFileReference(second)}`
  await groups.send(
    { groupId, messageId: 'post', revision: store.get(groupId).revision, text },
    { local: true }
  )
  await vi.waitFor(() =>
    expect(store.message('post')?.remoteAsks?.map((ask) => ask.state)).toEqual(['failed', 'sent'])
  )

  const [atlasAsk, novaAsk] = store.message('post')?.remoteAsks ?? []
  if (!atlasAsk || !novaAsk) {
    throw new Error('expected both remote asks')
  }
  expect(atlasSignal?.aborted).toBe(true)
  expect(uploadCalls.filter((call) => call.method === 'uploadAbort')).toEqual([
    { method: 'uploadAbort', uploadId: 'up-1', offset: undefined, signal: undefined }
  ])
  expect(
    uploadCalls.filter((call) => call.uploadId === 'up-1' && call.method === 'uploadAppend')
  ).toHaveLength(1)
  expect(
    uploadCalls.filter((call) => call.method === 'uploadCommit').map((call) => call.uploadId)
  ).toEqual(['up-2', 'up-3'])
  expect(uploaded).toEqual(['big.bin', 'big.bin', 'second.pdf'])
  expect(delivered.map((mail) => mail.to)).toEqual(['bot:bot-1'])
  expect(atlasAsk).toMatchObject({ state: 'failed', stopped: true })
  expect(atlasAsk.error).toBeUndefined()
  expect(botGroupRemoteAskLines(atlasAsk, (key) => key)).toMatchObject({
    problem: false,
    detail: null
  })
  expect(novaAsk).toMatchObject({ state: 'sent' })
  expect(novaAsk.stopped).toBeUndefined()
})

it('sends the file a post names, not one whose name lacks its last mark', async () => {
  const { groups, store, groupId, delivered, uploaded } = pairedRoom()
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-file-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  for (const name of ['plan.pdf', 'plan.pdf!']) {
    writeFileSync(join(directory, name), name)
  }
  const { revision } = store.get(groupId)
  const text = `@Atlas read ${formatNativeChatFileReference(join(directory, 'plan.pdf!'))}`
  await groups.send({ groupId, messageId: 'post', revision, text }, { local: true })
  await vi.waitFor(() => expect(delivered).toHaveLength(1))
  expect(uploaded).toEqual(['plan.pdf!'])

  rmSync(join(directory, 'plan.pdf!'))
  mkdirSync(join(directory, 'plan.pdf!'))
  const both = `${text} then @"${join(directory, 'plan.pdf')}"`
  await groups.send({ groupId, messageId: 'both', revision, text: both }, { local: true })
  await vi.waitFor(() => expect(delivered).toHaveLength(2))
  expect(delivered[1].body).toContain(`@Atlas read plan.pdf! then @${STORED}`)
  expect(delivered[1].body).toContain("weren't sent to you: plan.pdf")
})

it('keeps posts to a member on another computer in order while a file is copied', async () => {
  const { groups, store, groupId, delivered, reached, uploading } = pairedRoom()
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-file-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const plan = join(directory, 'plan.pdf')
  writeFileSync(plan, 'plan')
  const copied = Promise.withResolvers<void>()
  uploading.mockReturnValue(copied.promise)
  const { revision } = store.get(groupId)
  const first = `@Atlas sum up ${formatNativeChatFileReference(plan)}`
  await groups.send({ groupId, messageId: 'first', revision, text: first }, { local: true })
  await vi.waitFor(() => expect(uploading).toHaveBeenCalled())
  await groups.send({ groupId, messageId: 'second', revision, text: '@Atlas only the end' })
  await vi.waitFor(() => expect(reached).toHaveBeenCalledTimes(2))
  setImmediate(copied.resolve)
  await vi.waitFor(() => expect(delivered).toHaveLength(2))
  const asked = (id: string) => store.message(id)?.remoteAsks?.[0].requestId
  expect(delivered.map(({ messageId }) => messageId)).toEqual([asked('first'), asked('second')])
})

it('recovers interrupted remote handoffs once after restart, including late >64 KB answers', async () => {
  const { groups, store, groupId, askAtlas, answer, restart, handOffs, settled } = pairedRoom()
  askAtlas('q-1')
  const lock = Promise.withResolvers<void>()
  groups.queues.set(groupId, lock.promise)
  answer('q-1', '@Bob build is green')
  answer('q-1', `${'x'.repeat(65_000)} @Eve check the tail`)
  const db = groups.runtime.parts.orchestration.getOrchestrationDb()
  expect(db.inbox.getUnreadMessages(botGroupRoomMailAddress(groupId))).toEqual([])
  expect(store.pendingRemoteHandOffs(0)).toHaveLength(2)
  expect(handOffs()).toEqual([])

  const restored = restart()
  lock.resolve()
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  await settled(restored)
  expect(handOffs(restored)).toEqual(['Atlas asked Bob', 'Atlas asked Eve'])
  expect(restored.store.pendingRemoteHandOffs(0)).toEqual([])
})

it('defers a remote handoff across quit veto and never wakes a paused target after unpause', async () => {
  const { groups, store, bots, askAtlas, answer, handOffs, settled } = pairedRoom()
  await resumeBotGroupReplies(groups, () => true)
  askAtlas('q-1')
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  answer('q-1', '@Bob build is green')
  expect(store.pendingRemoteHandOffs(0)).toHaveLength(1)
  expect(handOffs()).toEqual([])
  clearHostQuitPending()
  await vi.waitFor(() => expect(handOffs()).toEqual(['Atlas asked Bob']))
  await settled()
  expect(store.pendingRemoteHandOffs(0)).toEqual([])

  bots[2].paused = true
  answer('q-1', '@Eve one more check')
  await vi.waitFor(() => expect(store.pendingRemoteHandOffs(0)).toEqual([]))
  await settled()
  bots[2].paused = false
  await resumeBotGroupReplies(groups, () => true)
  expect(handOffs()).toEqual(['Atlas asked Bob'])
})
