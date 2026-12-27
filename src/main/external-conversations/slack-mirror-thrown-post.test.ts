// A mirrored post whose sending throws must settle as failed: left posting, it holds the turn's
// reply with no Retry or Dismiss until a restart.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { SlackMirror } from './slack-mirror'

const parserChunk = vi.hoisted(() => ({ missing: false }))
vi.mock(
  '#shared/native-chat/attachments/native-chat-text-attachment-references',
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
  const cloud: { statusThrows: boolean; external?: true; posted: unknown[]; replies: number } = {
    statusThrows: !chosen,
    posted: [],
    replies: 0
  }
  const failed = Promise.withResolvers<void>()
  const linked = () => readLinks(store, { worktreeId: WORKTREE, sshHostId: null })[0]
  const post = () => linked()?.mirrorPosts?.[ITEM]
  const mirror = new SlackMirror({
    store,
    onLinked: () => {
      if (post()?.state === 'failed') {
        failed.resolve()
      }
    },
    cloud: () => ({
      cloudFeatures: () => new Set(['slack.mirror']),
      call: async (path, sent, schema) => {
        if (path.includes('/mirror/status')) {
          if (cloud.statusThrows) {
            throw new Error('status threw')
          }
          return { ok: true, value: schema.parse({ customize: true, external: cloud.external }) }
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
  mirror.admitted({
    workspaceId: WORKTREE,
    sessionId: 's1',
    clientMessageId: 'c1',
    body,
    joinsRunningTurn: false
  })
  await failed.promise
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
  return { mirror, cloud, post, linked }
}

beforeEach(() => {
  parserChunk.missing = false
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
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

it('retries a held message after mirroring is switched off without enabling future posts', async () => {
  parserChunk.missing = true
  const { mirror, cloud, post, linked } = await heldBehindThrownPost(true)
  mirror.setMirror('s1', false)
  parserChunk.missing = false
  expect(await Promise.all([mirror.retry('s1', ITEM), mirror.retry('s1', ITEM)])).toEqual([
    true,
    false
  ])
  expect(post()?.state).toBe('posted')
  expect(linked()?.mirror).toBe(false)
  expect(cloud).toMatchObject({ posted: [{ clientMessageId: 'c1', text: 'hello' }], replies: 1 })
})

it('does not revive a failed post dismissed while Retry reads the message', async () => {
  parserChunk.missing = true
  const { mirror, cloud, post } = await heldBehindThrownPost(true)
  parserChunk.missing = false
  const retry = mirror.retry('s1', ITEM)
  expect(mirror.dismiss('s1', ITEM)).toBe(true)
  expect(await retry).toBe(false)
  expect(post()).toBeUndefined()
  expect(cloud).toMatchObject({ posted: [], replies: 1 })
})

it('never posts on Retry to a Slack Connect or unread thread once mirroring is off', async () => {
  const { mirror, cloud, post } = await heldBehindThrownPost(false)
  mirror.setMirror('s1', false)
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('failed')
  expect(cloud).toMatchObject({ posted: [], replies: 0 })

  cloud.statusThrows = false
  cloud.external = true
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('failed')
  expect(cloud).toMatchObject({ posted: [], replies: 0 })
})

it('never posts on Retry with mirroring off to a thread shared since its last status read', async () => {
  parserChunk.missing = true
  const { mirror, cloud, post, linked } = await heldBehindThrownPost(true)
  parserChunk.missing = false
  await mirror.status('s1')
  mirror.setMirror('s1', false)
  expect(linked()).toMatchObject({ mirror: false, mirrorExternal: false })

  cloud.statusThrows = true
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('failed')
  expect(cloud).toMatchObject({ posted: [], replies: 0 })

  cloud.statusThrows = false
  cloud.external = true
  expect(await mirror.retry('s1', ITEM)).toBe(true)
  expect(post()?.state).toBe('failed')
  expect(cloud).toMatchObject({ posted: [], replies: 0 })
})
