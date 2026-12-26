// A mirrored post whose sending throws must settle as failed: left posting, it holds the turn's
// reply with no Retry or Dismiss until a restart.
import { beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { isLarkOwnerDmMirrorLink } from '#shared/connectors/conversation-mirror-presentation'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { ChatDeliveries } from './external-conversation-chat-delivery'
import { ToldTurns } from './external-conversation-turn-state'
import { releaseHeldTurnEnds, withHeldTurnEnd } from './slack-mirror-held'
import { SlackMirror } from './slack-mirror'

const parserChunk = vi.hoisted(() => ({ missing: false }))
vi.mock(
  '../../shared/native-chat/attachments/native-chat-text-attachment-references',
  async (importOriginal) => {
    const actual = await importOriginal<object>()
    return {
      ...actual,
      get nativeChatTextAttachmentParts() {
        if (parserChunk.missing) {
          throw new Error('Cannot find module')
        }
        return Reflect.get(actual, 'nativeChatTextAttachmentParts')
      }
    }
  }
)

const WORKTREE = 'repo-1::/w'
const THREAD = 'T1:C1:1700000000.000100:UBOT'
const ITEM = 'orca:c1'
const body: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello' }]
}

/** A chat whose first message failed to send and whose turn then ended, its reply held. */
async function heldBehindThrownPost(chosen: boolean) {
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: THREAD,
    sessionId: 's1',
    agent: 'claude',
    paneKey: 'native-chat:s1',
    bot: { kind: 'bot', botId: 'b1' },
    createdAt: 1,
    mirror: true,
    ...(chosen ? { mirrorChosen: true } : {})
  }
  let record: { externalConversations?: unknown; hostId: typeof LOCAL_EXECUTION_HOST_ID } = {
    externalConversations: [link],
    hostId: LOCAL_EXECUTION_HOST_ID
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === WORKTREE ? record : undefined),
    setWorktreeMeta: (_target, updates) => void (record = { ...record, ...updates }),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [WORKTREE]: record })
  }
  const cloud: { statusThrows: boolean; posted: unknown[]; replies: number } = {
    statusThrows: !chosen,
    posted: [],
    replies: 0
  }
  const mirror = new SlackMirror({
    store,
    cloud: () => ({
      cloudFeatures: () => new Set(['slack.mirror']),
      call: async (path, sent, schema) => {
        if (path.includes('/mirror/status')) {
          if (cloud.statusThrows) {
            throw new Error('status threw')
          }
          return { ok: true, value: schema.parse({ customize: true }) }
        }
        cloud.posted.push(sent)
        return { ok: true, value: schema.parse({ ts: '1' }) }
      }
    }),
    orcaName: () => 'Owner',
    botSetting: () => true,
    readMessage: async () => body,
    emitTurnEnd: () => {
      cloud.replies += 1
      return true
    },
    signal: new AbortController().signal
  })
  const post = () =>
    readLinks(store, { worktreeId: WORKTREE, sshHostId: null })[0]?.mirrorPosts?.[ITEM]
  mirror.admitted({
    workspaceId: WORKTREE,
    sessionId: 's1',
    clientMessageId: 'c1',
    body,
    joinsRunningTurn: false
  })
  await vi.waitFor(() => expect(post()?.state).toBe('failed'))
  mirror.turnEnded('s1')?.release({
    kind: 'turn-ended',
    conversation: { source: 'slack', externalId: THREAD },
    worktreeId: WORKTREE,
    paneKey: 'native-chat:s1',
    turnId: 1,
    stopReason: 'success',
    at: 1
  })
  expect(cloud).toMatchObject({ posted: [], replies: 0 })
  return { mirror, cloud, post }
}

beforeEach(() => {
  parserChunk.missing = false
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('posts on Retry, then its held reply, after the parser chunk failed to load', async () => {
  parserChunk.missing = true
  const { mirror, cloud, post } = await heldBehindThrownPost(true)
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('failed')
  expect(cloud.replies).toBe(0)

  parserChunk.missing = false
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('posted')
  expect(cloud.posted).toMatchObject([{ clientMessageId: 'c1', text: 'hello' }])
  expect(cloud.replies).toBe(1)
})

it('never posts to a thread whose status read threw until Retry reads it', async () => {
  const { mirror, cloud, post } = await heldBehindThrownPost(false)
  cloud.statusThrows = false
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('posted')
  expect(cloud).toMatchObject({ posted: [{ clientMessageId: 'c1' }], replies: 1 })
})

it('never sends a Slack-admitted message to a replacement Lark link after async status preflight', async () => {
  const slackLink: ExternalConversationLink = {
    source: 'slack',
    externalId: THREAD,
    sessionId: 's1',
    agent: 'claude',
    paneKey: 'native-chat:s1',
    bot: { kind: 'bot', botId: 'b1' },
    createdAt: 1,
    mirror: true
  }
  const replacementLarkLink: ExternalConversationLink = {
    source: 'lark',
    externalId: 'cli_a:oc_dm:om_root',
    sessionId: 's1',
    agent: 'claude',
    paneKey: 'native-chat:s1',
    bot: { kind: 'bot', botId: 'b1' },
    opener: { role: 'owner', dm: true },
    createdAt: 2,
    mirror: true,
    mirrorChosen: true
  }
  let record: { externalConversations?: unknown; hostId: typeof LOCAL_EXECUTION_HOST_ID } = {
    externalConversations: [slackLink],
    hostId: LOCAL_EXECUTION_HOST_ID
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === WORKTREE ? record : undefined),
    setWorktreeMeta: (_target, updates) => void (record = { ...record, ...updates }),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [WORKTREE]: record })
  }

  let releaseStatus: (() => void) | null = null
  const statusStarted = new Promise<void>((resolve) => {
    releaseStatus = resolve
  })
  let resolveStatus!: () => void
  const statusGate = new Promise<void>((resolve) => {
    resolveStatus = resolve
  })
  const cloudPosted: unknown[] = []
  const larkPost = vi.fn(async () => ({ ok: true }))

  const mirror = new SlackMirror({
    accepts: isLarkOwnerDmMirrorLink,
    transport: () => ({
      available: (link) => link.source === 'lark',
      defaultOn: () => false,
      status: async () => ({ customize: true }),
      post: larkPost
    }),
    store,
    cloud: () => ({
      cloudFeatures: () => new Set(['slack.mirror']),
      call: async (path, sent, schema) => {
        if (path.includes('/mirror/status')) {
          releaseStatus?.()
          await statusGate
          return { ok: true, value: schema.parse({ customize: true }) }
        }
        cloudPosted.push(sent)
        return { ok: true, value: schema.parse({ ts: '1' }) }
      }
    }),
    orcaName: () => 'Owner',
    botSetting: () => true,
    readMessage: async () => body,
    emitTurnEnd: () => true,
    signal: new AbortController().signal
  })

  mirror.admitted({
    workspaceId: WORKTREE,
    sessionId: 's1',
    clientMessageId: 'c1',
    body,
    joinsRunningTurn: false
  })
  await statusStarted

  // Replace the Slack link with an opted-in Lark link while Slack status preflight is in flight.
  record = { ...record, externalConversations: [replacementLarkLink] }
  resolveStatus()
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }

  expect(larkPost).not.toHaveBeenCalled()
  expect(cloudPosted).toEqual([])
  const current = readLinks(store, { worktreeId: WORKTREE, sshHostId: null })[0]
  expect(current?.source).toBe('lark')
  expect(current?.mirrorPosts).toBeUndefined()
  expect(current?.mirrorExternal).toBeUndefined()
})

it('refuses setMirror on an uncontinued Lark group topic and honors explicit Retry when mirroring is off', async () => {
  const larkGroupLink: ExternalConversationLink = {
    source: 'lark',
    externalId: 'cli_a:omt_group_1',
    sessionId: 's_group',
    agent: 'claude',
    paneKey: 'native-chat:s_group',
    bot: { kind: 'bot', botId: 'b1' },
    createdAt: 1
  }
  const larkContinuedDmLink: ExternalConversationLink = {
    source: 'lark',
    externalId: 'cli_a:omt_dm_1',
    sessionId: 's_dm',
    agent: 'claude',
    paneKey: 'native-chat:s_dm',
    bot: { kind: 'bot', botId: 'b1' },
    opener: { role: 'owner', dm: true },
    mirror: false,
    mirrorChosen: true,
    mirrorPosts: { [ITEM]: { state: 'failed', at: 1, error: 'transient' } },
    createdAt: 1
  }
  let record: { externalConversations?: unknown; hostId: typeof LOCAL_EXECUTION_HOST_ID } = {
    externalConversations: [larkGroupLink, larkContinuedDmLink],
    hostId: LOCAL_EXECUTION_HOST_ID
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === WORKTREE ? record : undefined),
    setWorktreeMeta: (_target, updates) => void (record = { ...record, ...updates }),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [WORKTREE]: record })
  }
  const larkPost = vi.fn(async () => ({ ok: true }))
  const mirror = new SlackMirror({
    accepts: isLarkOwnerDmMirrorLink,
    transport: () => ({
      available: isLarkOwnerDmMirrorLink,
      defaultOn: () => false,
      status: async () => ({ customize: true }),
      post: larkPost
    }),
    store,
    cloud: () => null,
    orcaName: () => 'Owner',
    botSetting: () => true,
    readMessage: async () => body,
    emitTurnEnd: () => true,
    signal: new AbortController().signal
  })

  expect(mirror.setMirror('s_group', true)).toBe(false)
  const groupAfter = readLinks(store, { worktreeId: WORKTREE, sshHostId: null }).find(
    (entry) => entry.sessionId === 's_group'
  )
  expect(groupAfter?.mirror).toBeUndefined()
  expect(groupAfter?.mirrorChosen).toBeUndefined()

  expect(await mirror.retry('s_dm', ITEM)).toBe(true)
  expect(larkPost).toHaveBeenCalledTimes(1)
  const dmAfter = readLinks(store, { worktreeId: WORKTREE, sshHostId: null }).find(
    (entry) => entry.sessionId === 's_dm'
  )
  expect(dmAfter?.mirror).toBe(false)
  expect(dmAfter?.mirrorPosts?.[ITEM]?.state).toBe('posted')
})

it('does not route a mirrored Lark turn answer to a successor binding that replaced the link mid-turn', async () => {
  const originalLark: ExternalConversationLink = {
    source: 'lark',
    externalId: 'cli_a:omt_orig_1',
    sessionId: 's_swap',
    agent: 'claude',
    paneKey: 'native-chat:s_swap',
    bot: { kind: 'bot', botId: 'b1' },
    opener: { role: 'owner', dm: true },
    mirror: true,
    mirrorChosen: true,
    createdAt: 1
  }
  const successorLark: ExternalConversationLink = {
    ...originalLark,
    externalId: 'cli_a:omt_successor_2',
    createdAt: 2
  }
  let record: { externalConversations?: unknown; hostId: typeof LOCAL_EXECUTION_HOST_ID } = {
    externalConversations: [originalLark],
    hostId: LOCAL_EXECUTION_HOST_ID
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === WORKTREE ? record : undefined),
    setWorktreeMeta: (_target, updates) => void (record = { ...record, ...updates }),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [WORKTREE]: record })
  }
  const emitted: unknown[] = []
  const mirror = new SlackMirror({
    accepts: isLarkOwnerDmMirrorLink,
    transport: () => ({
      available: isLarkOwnerDmMirrorLink,
      defaultOn: () => false,
      status: async () => ({ customize: true }),
      post: async () => ({ ok: true })
    }),
    store,
    cloud: () => null,
    orcaName: () => 'Owner',
    botSetting: () => true,
    readMessage: async () => body,
    emitTurnEnd: (event) => {
      emitted.push(event)
      return true
    },
    signal: new AbortController().signal
  })

  mirror.admitted({
    workspaceId: WORKTREE,
    sessionId: 's_swap',
    clientMessageId: 'c1',
    body,
    joinsRunningTurn: false
  })
  await vi.waitFor(() =>
    expect(
      readLinks(store, { worktreeId: WORKTREE, sshHostId: null })[0]?.mirrorPosts?.[ITEM]?.state
    ).toBe('posted')
  )

  // Replace the link before turn end.
  record = { ...record, externalConversations: [successorLark] }
  expect(mirror.turnPosted('s_swap', successorLark)).toBe(false)
  expect(mirror.turnEnded('s_swap', successorLark)).toBeNull()
  expect(emitted).toEqual([])
})

it('does not let a replacement binding inherit an adopted in-flight turn delivery or told state', () => {
  const deliveries = new ChatDeliveries(() => {})
  const original = { source: 'lark' as const, externalId: 'cli_a:omt_orig_1' }
  const replacement = { source: 'lark' as const, externalId: 'cli_a:omt_replacement_2' }

  deliveries.markDelivered('s_adopt', original)
  expect(deliveries.pending('s_adopt', original)).toBe(true)
  expect(deliveries.pending('s_adopt', replacement)).toBe(false)
  expect(deliveries.origin('s_adopt', 100, replacement)).toBe('local')

  const told = new ToldTurns()
  told.set('native-chat:s_adopt', true, original)
  expect(told.forLink({ paneKey: 'native-chat:s_adopt', ...original })?.owned).toBe(true)
  expect(told.forLink({ paneKey: 'native-chat:s_adopt', ...replacement })).toBeNull()
})

it('preserves Lark request metadata when releasing held turn ends', () => {
  const link: ExternalConversationLink = {
    source: 'lark',
    externalId: 'cli_a:omt_held_1',
    sessionId: 's_held',
    agent: 'claude',
    paneKey: 'native-chat:s_held',
    bot: { kind: 'bot', botId: 'b1' },
    opener: { role: 'owner', dm: true },
    mirror: true,
    mirrorChosen: true,
    createdAt: 1
  }
  const held = withHeldTurnEnd(
    link,
    {
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: 'cli_a:omt_held_1' },
      worktreeId: WORKTREE,
      paneKey: 'native-chat:s_held',
      turnId: 7,
      stopReason: 'success',
      at: 200,
      answers: ['om_req_1', 'om_req_2'],
      stateOnly: true,
      paused: true,
      resumes: true,
      adopted: true,
      answerDeliveryId: 'om_req_2'
    },
    [ITEM]
  )
  const { ready } = releaseHeldTurnEnds(held, ITEM)
  expect(ready).toHaveLength(1)
  expect(ready[0]).toMatchObject({
    answers: ['om_req_1', 'om_req_2'],
    stateOnly: true,
    paused: true,
    resumes: true,
    adopted: true,
    answerDeliveryId: 'om_req_2'
  })
})
