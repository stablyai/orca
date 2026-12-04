import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  ExternalConversationLink,
  SlackMirrorPost
} from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { SlackMirror } from './slack-mirror'
import type { SlackMirrorCloud } from './slack-mirror-cloud'
import { displaySlackMirrorKeys } from './slack-mirror-link-keys'

const workspace = { worktreeId: 'repo-1::/w', sshHostId: null }
const original = agentJournalSubmissionKey('first-send')
const visible = agentJournalSubmissionKey('visible-send')
const final = agentJournalSubmissionKey('final-send')
const message = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})

function thread(failedFirst = false) {
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: 'T1:C9:1700000000.000100:U5',
    sessionId: 's1',
    agent: 'claude',
    paneKey: 'native-chat:s1',
    bot: { kind: 'bot', botId: 'b1' },
    createdAt: 1,
    mirror: true,
    mirrorChosen: true
  }
  let record: {
    externalConversations?: unknown
    hostId: typeof LOCAL_EXECUTION_HOST_ID
  } = { externalConversations: [link], hostId: LOCAL_EXECUTION_HOST_ID }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === workspace.worktreeId ? record : undefined),
    setWorktreeMeta: (_target, updates) => {
      record = { ...record, ...updates }
    },
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [workspace.worktreeId]: record })
  }
  const calls: { path: string; body: unknown }[] = []
  const deleted = new Set<string>()
  let deleteReply: Promise<void> | undefined
  let updateReply: Promise<void> | undefined
  let readReply: Promise<void> | undefined
  let flushesUntilFailure = 0
  const cloud: SlackMirrorCloud = {
    cloudFeatures: () => new Set(['slack.mirror']),
    call: async (path, body, schema) => {
      const route = path.split('/mirror')[1] || '/post'
      calls.push({ path: route, body })
      if (failedFirst && calls.length === 1) {
        return { ok: false, status: 409, error: 'transient', retryAfterMs: null }
      }
      if (route === '/update') {
        await updateReply
      }
      if (
        (route === '/delete' || route === '/post') &&
        typeof body === 'object' &&
        body !== null &&
        'clientMessageId' in body &&
        typeof body.clientMessageId === 'string'
      ) {
        const { clientMessageId } = body
        if (deleted.has(clientMessageId)) {
          return { ok: false, status: 409, error: 'deleted', retryAfterMs: null }
        }
        if (route === '/delete') {
          deleted.add(clientMessageId)
          await deleteReply
        }
      }
      return { ok: true, value: schema.parse(path.endsWith('/mirror') ? { ts: '1.2' } : undefined) }
    }
  }
  const messages = new Map([[original, message('Update staging')]])
  let newest = 'first-send'
  const restart = () =>
    new SlackMirror({
      store,
      cloud: () => cloud,
      orcaName: () => 'Sam',
      botSetting: () => undefined,
      readMessage: async (_sessionId, id) => {
        await readReply
        return messages.get(agentJournalSubmissionKey(id)) ?? null
      },
      readmittedIds: async (_sessionId, ids) =>
        ids.includes('first-send') && newest !== 'first-send'
          ? [
              {
                clientMessageId: 'first-send',
                firstAdmittedAs: 'first-send',
                latestAdmittedAs: newest
              }
            ]
          : [],
      flush: async () => {
        if (flushesUntilFailure > 0 && --flushesUntilFailure === 0) {
          throw new Error('profile write interrupted')
        }
      },
      emitTurnEnd: () => true,
      signal: new AbortController().signal
    })
  const mirror = restart()
  const send = (clientMessageId: string, body: AgentJournalMessageItem, firstAdmittedAs?: string) =>
    mirror.admitted({
      sessionId: 's1',
      workspaceId: workspace.worktreeId,
      clientMessageId,
      body,
      joinsRunningTurn: false,
      ...(firstAdmittedAs ? { firstAdmittedAs } : {})
    })
  return {
    mirror,
    restart,
    calls,
    interruptFlush: (number: number) => {
      flushesUntilFailure = number
    },
    deferDeleteReply: () => {
      const reply = Promise.withResolvers<void>()
      deleteReply = reply.promise
      return reply.resolve
    },
    deferUpdateReply: () => {
      const reply = Promise.withResolvers<void>()
      updateReply = reply.promise
      return reply.resolve
    },
    deferRead: () => {
      const reply = Promise.withResolvers<void>()
      readReply = reply.promise
      return reply.resolve
    },
    posts: () => readLinks(store, workspace)[0]?.mirrorPosts,
    simulateStableLinkRewrite: () => {
      const [stable] = record.externalConversations as ExternalConversationLink[]
      const mirrorPosts = Object.fromEntries(
        Object.entries(stable!.mirrorPosts ?? {}).map(([key, { state, at, error }]) => [
          key,
          { state, at, ...(error ? { error } : {}) } satisfies SlackMirrorPost
        ])
      )
      record = { ...record, externalConversations: [{ ...stable!, mirrorPosts }] }
      return mirrorPosts
    },
    link: () => readLinks(store, workspace)[0],
    admit: () => send('first-send', messages.get(original)!),
    redeliver: (text: string, replace = false, id = 'visible-send') => {
      const body: AgentJournalMessageItem = {
        ...message(text),
        ...(replace ? { typedBy: { by: 'device', deviceId: 'phone', account: 'Sam' } } : {})
      }
      messages.set(agentJournalSubmissionKey(id), body)
      newest = id
      send(id, body, 'first-send')
    }
  }
}

it('keeps the next handover linked after Retry recovers an interrupted replacement', async () => {
  const chat = thread()
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('posted')
  chat.interruptFlush(2)
  chat.redeliver('Update production', true)
  await expect.poll(() => chat.posts()?.[visible]?.state).toBe('failed')
  expect(await chat.mirror.retry('s1', visible)).toBe(true)
  chat.redeliver('Update staging', true, 'final-send')

  await expect.poll(() => chat.posts()?.[final]?.state).toBe('posted')
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/delete', body: { clientMessageId: 'first-send' } },
    { path: '/post', body: { clientMessageId: 'visible-send', text: 'Update production' } },
    { path: '/update', body: { clientMessageId: 'visible-send', text: 'Update staging' } }
  ])
})

it('leaves a moved Retry failed when the mirror is turned off while it reads', async () => {
  const chat = thread(true)
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('failed')
  chat.redeliver('Update production')
  const release = chat.deferRead()
  const retry = chat.mirror.retry('s1', visible)
  chat.mirror.setMirror('s1', false)
  release()

  await retry
  expect(chat.link()?.mirror).toBe(false)
  expect(chat.posts()?.[visible]?.state).toBe('failed')
  expect(chat.calls).toHaveLength(1)
})

it('projects a valid stored alias even beside malformed old records', () => {
  const link = thread().link()!
  Object.assign(link, {
    mirrorPosts: { broken: null, [original]: { state: 'posted', at: 1, visibleItemId: visible } },
    mirrorHeld: [null]
  })
  expect(displaySlackMirrorKeys(link).mirrorPosts?.[visible]).toEqual({
    state: 'posted',
    at: 1,
    clientMessageId: 'first-send'
  })
})

it('keeps the original cloud key for a stable host and restores Retry on the new item after re-upgrade', async () => {
  const chat = thread(true)
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('failed')
  chat.redeliver('Update production')
  expect(chat.posts()?.[visible]?.state).toBe('failed')

  const savedByStable = chat.simulateStableLinkRewrite()
  expect(Object.keys(savedByStable)).toEqual([original])
  const upgraded = chat.restart()
  await upgraded.restoreDisplay('s1')
  expect(await upgraded.retry('s1', visible)).toBe(true)
  expect(await upgraded.deleteFromSlack('s1', visible)).toBe(true)
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/update', body: { clientMessageId: 'first-send', text: 'Update production' } },
    { path: '/delete', body: { clientMessageId: 'first-send' } }
  ])
})

it('keeps mirroring off when it is turned off while Retry reads the failed message', async () => {
  const chat = thread(true)
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('failed')
  const release = chat.deferRead()
  const retry = chat.mirror.retry('s1', original)
  chat.mirror.setMirror('s1', false)
  release()

  expect(await retry).toBe(false)
  expect(chat.link()?.mirror).toBe(false)
  expect(chat.calls).toHaveLength(1)
})

it('applies the latest text when a second handover overtakes a Slack edit', async () => {
  const chat = thread()
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('posted')
  const release = chat.deferUpdateReply()
  chat.redeliver('Update production')
  await expect.poll(() => chat.calls.length).toBe(2)
  chat.redeliver('Update staging', false, 'final-send')
  release()

  await expect.poll(() => chat.posts()?.[final]?.state).toBe('posted')
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send', text: 'Update staging' } },
    { path: '/update', body: { clientMessageId: 'first-send', text: 'Update production' } },
    { path: '/update', body: { clientMessageId: 'first-send', text: 'Update staging' } }
  ])
})

it('edits one Slack post and keeps Delete on the visible message after redelivery', async () => {
  const chat = thread()
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('posted')
  chat.redeliver('Update production')
  await expect.poll(() => chat.posts()?.[visible]?.state).toBe('posted')
  expect(chat.posts()?.[original]).toBeUndefined()
  expect(await chat.mirror.deleteFromSlack('s1', visible)).toBe(true)
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/update', body: { clientMessageId: 'first-send', text: 'Update production' } },
    { path: '/delete', body: { clientMessageId: 'first-send' } }
  ])
  expect(chat.posts()?.[visible]).toBeUndefined()
})

it('retries a failed earlier post under its original ID and applies the current text', async () => {
  const chat = thread(true)
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('failed')
  chat.redeliver('Update production')
  expect(chat.posts()?.[visible]?.state).toBe('failed')
  expect(await chat.mirror.retry('s1', visible)).toBe(true)
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/update', body: { clientMessageId: 'first-send', text: 'Update production' } }
  ])
  expect(chat.posts()?.[visible]?.state).toBe('posted')
})

it('finishes replacing a post after Slack deletes it but the old app never receives the reply', async () => {
  const chat = thread()
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('posted')
  chat.deferDeleteReply()
  chat.redeliver('Update production', true)
  await expect.poll(() => chat.calls.length).toBe(2)

  const restarted = chat.restart()
  expect(chat.posts()?.[visible]?.state).toBe('failed')
  expect(await restarted.retry('s1', visible)).toBe(true)
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/delete', body: { clientMessageId: 'first-send' } },
    { path: '/delete', body: { clientMessageId: 'first-send' } },
    { path: '/post', body: { clientMessageId: 'visible-send', text: 'Update production' } }
  ])
  expect(chat.posts()?.[visible]?.state).toBe('posted')
})

it('does not repost a redelivered message while Delete from Slack is in flight', async () => {
  const chat = thread()
  chat.admit()
  await expect.poll(() => chat.posts()?.[original]?.state).toBe('posted')
  const release = chat.deferDeleteReply()
  const deleting = chat.mirror.deleteFromSlack('s1', original)
  await expect.poll(() => chat.calls.length).toBe(2)
  chat.redeliver('Update production', true)
  release()

  expect(await deleting).toBe(true)
  expect(chat.posts()).toEqual({})
  expect(chat.calls).toMatchObject([
    { path: '/post', body: { clientMessageId: 'first-send' } },
    { path: '/delete', body: { clientMessageId: 'first-send' } }
  ])
})
