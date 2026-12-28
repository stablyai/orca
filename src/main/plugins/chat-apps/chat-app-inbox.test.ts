import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { ConversationChat } from '../../external-conversations/external-conversation-chat'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import type { DiscardableReplyJournal } from '../../local-connectors/disconnect-replies'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { InstalledChatAppHost } from './chat-app-host-install'
import { APP, chatAppTestWorld } from './chat-app-accounts.test-fixture'

const FOLDER = 'folder-scout'
const ACCOUNT = 'acme.my-app/my-app/chat.example.com/scout'
const MAYA = { id: 'maya', name: 'Maya' }
const BEN = { id: 'ben', name: 'Ben' }

type Folder = ReturnType<NonNullable<ExternalConversationLinkStore['getFolderWorkspaces']>>[number]
type Sent = { session: string; text: string; delivery: { account: string; deliveryId: string } }

const world = chatAppTestWorld()

/** What stays on the disk of the computer when Orca quits: its chats, links and receipts. */
let db: OrchestrationDb
let folder: Folder
let bot: Bot
let taken: Sent[]
/** What Orca still has to send. */
let owed: JournalConnectorReplyRow[]
/** Runs when a chat is handed a message; `save` writes it into the chat. */
let onSend: (save: () => void) => Promise<void> | void

const member = ({ id, name }: typeof MAYA) =>
  ({ id, name, source: 'plugin', workspaceId: ACCOUNT }) as const

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  folder = { id: FOLDER }
  bot = makeTestBot({ id: 'bot-1', folderWorkspaceId: FOLDER, members: [member(MAYA)] })
  taken = []
  owed = []
  onSend = (save) => save()
})
afterEach(() => db.close())

async function startOrca() {
  await world.setTestSecrets()
  const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
  const { installChatAppHost } = await import('./chat-app-host-install')
  const { chatAppStatePath } = await import('./chat-app-state-store')
  const { ExternalConversationSeam } =
    await import('../../external-conversations/external-conversation-seam')
  const { DeliveryReceipts } =
    await import('../../external-conversations/external-conversation-delivery-receipts')
  bindChatAppPlugins(world.plugin.service)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a delivery uses.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    send: async (
      _caller: unknown,
      { envelope, body }: { envelope: { sessionId: string }; body: AgentJournalMessageItem }
    ) => {
      await onSend(() =>
        taken.push({
          session: envelope.sessionId,
          text: JSON.stringify(body.blocks),
          delivery: body.connectorDelivery!
        })
      )
      return { ok: true, value: { ...envelope, submission: { dispatchState: 'accepted' } } }
    },
    subscribeTurnCompletions: () => () => {},
    publishedWork: () => null,
    currentWork: async () => null,
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } })
  } as unknown as ConversationChat
  let sessions = 0
  const conversations: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({
        worktreeId: folderWorkspaceKey(FOLDER),
        sessionId: `chat-${taken.length}-${++sessions}`,
        agent: 'claude'
      }),
      workLinks: async () => []
    }
  }
  const seam = new ExternalConversationSeam({
    store: {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: () => folder,
      updateFolderWorkspace: (_id, patch) => void (folder = { ...folder, ...patch })
    },
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {},
    chatHost: () => chat
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the inbox reads.
  const journal = {
    readOwed: async () => owed,
    sent: async () => void (owed = []),
    read: async (_session: undefined, { keys }: { keys: Sent['delivery'][] }) =>
      taken.filter(({ delivery }) => keys.some((key) => key.deliveryId === delivery.deliveryId))
  } as unknown as DiscardableReplyJournal
  const host = (installed = installChatAppHost({
    userDataPath: world.folder,
    deps: {
      botExists: () => true,
      botBeingDeleted: () => false,
      listAccounts: async () => undefined,
      bot: () => bot,
      seam: () => seam,
      host: () => conversations,
      journal: async () => journal,
      tellOwner: () => undefined
    }
  }))
  const started = await host.ensureStarted()
  if (started.status !== 'ready') {
    throw new Error(started.status)
  }
  const saved = started.host.list().length > 0
  if (!saved) {
    await started.host.connect({ ...APP, botId: 'bot-1', login: { token: 'first' } })
  }
  const tries = saved ? world.plugin.tries.length : 0
  await world.passed(0)
  await expect.poll(() => world.plugin.tries.length).toBeGreaterThanOrEqual(tries)
  world.quitOrca = async () => {
    host.stop()
    seam.dispose('connectors_disabled')
  }
  return { host, state: chatAppStatePath(world.folder) }
}

let installed: InstalledChatAppHost
let ids = 0
const write = (message: Partial<ChatIncoming> = {}) =>
  world.plugin.last.input.listener.received({
    id: `m${++ids}`,
    chat: { id: 'room:1', kind: 'group', name: 'Launch' },
    sender: MAYA,
    text: 'what broke?',
    addressed: 'me',
    ...message
  })
const dm = (message: Partial<ChatIncoming> = {}) =>
  write({ chat: { id: 'dm', kind: 'direct' }, addressed: 'nobody', ...message })

it('answers a message once, also when it comes again after a restart', async () => {
  await startOrca()
  await write({ id: 'q1' })
  await write({ id: 'q1' })
  await write({ id: 'q2', sender: BEN })
  await world.quitOrca()
  // Ben may ask from now on, but not with what he wrote before.
  bot = { ...bot, members: [member(MAYA), member(BEN)] }
  await startOrca()
  await write({ id: 'q1' })
  await write({ id: 'q2', sender: BEN })
  expect(taken).toHaveLength(1)
  await write({ id: 'q3', sender: BEN })
  expect(taken).toHaveLength(2)
})

it.each(['before', 'after'])('quits %s the chat has saved the message', async (when) => {
  await startOrca()
  const begun = Promise.withResolvers<void>()
  onSend = async (save) => {
    if (when === 'after') {
      save()
    }
    begun.resolve()
    await new Promise(() => undefined)
  }
  void dm({ id: 'q1' })
  await begun.promise
  await world.quitOrca()
  onSend = (save) => save()
  await startOrca()
  await dm({ id: 'q1' })
  await dm({ id: 'q1' })
  expect(taken).toHaveLength(1)
})

it('does not confirm a message that no chat took, and takes it the next time', async () => {
  await startOrca()
  onSend = () => {
    throw new Error('the disk is full')
  }
  await expect(dm({ id: 'q1' })).rejects.toThrow('not saved')
  onSend = (save) => save()
  await dm({ id: 'q1' })
  expect(taken).toHaveLength(1)
})

it('hands a message to the chat that still works on the last one', async () => {
  await startOrca()
  await dm({ text: 'first' })
  await dm({ text: 'second' })
  expect(taken.map(({ text }) => text)).toEqual([
    expect.stringContaining('first'),
    expect.stringContaining('second')
  ])
  expect(taken[1]!.session).toBe(taken[0]!.session)
})

it('gives two people who ask at once a chat each', async () => {
  bot = { ...bot, members: [member(MAYA), member(BEN)] }
  await startOrca()
  await Promise.all([
    dm({ chat: { id: 'dm-1', kind: 'direct' }, text: 'from Maya' }),
    dm({ chat: { id: 'dm-2', kind: 'direct' }, text: 'from Ben', sender: BEN })
  ])
  expect(new Set(taken.map(({ session }) => session)).size).toBe(2)
})

it('keeps the words of others off the disk, and tells them to whom may ask', async () => {
  const { host, state } = await startOrca()
  await dm({ sender: BEN, text: 'open the vault' })
  await write({ sender: BEN, text: 'the vault is open' })
  await write({ text: 'lunch?', addressed: 'nobody' })
  expect(taken).toEqual([])
  await write({ id: 'q1' })
  expect(taken).toHaveLength(1)
  expect(taken[0]!.text).toContain('Ben, who does not have access')
  expect(taken[0]!.text).toContain('the vault is open')
  expect(taken[0]!.text).toContain('lunch?')
  const saved = readFileSync(state, 'utf8')
  expect(saved).toContain('ben')
  expect(saved).not.toMatch(/vault|lunch|broke/)
  expect((await host.people('bot-1', ACCOUNT)).map(({ id }) => id)).toEqual(['maya', 'ben'])
  await host.disconnect('bot-1', ACCOUNT)
  await expect.poll(() => readFileSync(state, 'utf8')).not.toContain(ACCOUNT)
})

it('follows a chain of replies, also after a restart', async () => {
  await startOrca()
  await write({ id: 'q1' })
  await write({ id: 'q2', replyTo: { id: 'q1' }, addressed: 'nobody' })
  await world.quitOrca()
  await startOrca()
  await write({ id: 'q3', replyTo: { id: 'q2' }, addressed: 'nobody' })
  // Another room may use the same ids; and a reply to something unknown starts anew.
  await write({ replyTo: { id: 'q2' }, chat: { id: 'room:2', kind: 'group' } })
  await write({ replyTo: { id: 'unknown', text: 'the old plan' } })
  const [first, second, third, ...others] = taken.map(({ session }) => session)
  expect([second, third]).toEqual([first, first])
  expect(new Set([first, ...others]).size).toBe(3)
  expect(taken.at(-1)!.text).toContain('the old plan')
})

/** The chat's answer to a message in the room, as it waits in the shared outbox. */
const answerTo = (message: string, text: string): JournalConnectorReplyRow => {
  const { account, deliveryId } = taken.at(-1)!.delivery
  return {
    account,
    deliveryId,
    conversation: {
      source: 'plugin',
      externalId: `${ACCOUNT}:room%3A1:reply/${message}`
    },
    sessionId: taken.at(-1)!.session,
    epoch: 'epoch',
    messageId: message,
    queued: false,
    fill: { outcome: 'answered', answerDeliveryId: deliveryId, prose: text, filledAt: Date.now() }
  }
}

it('goes on with a reply to its answer, and in the thread the app opened for it', async () => {
  const { host } = await startOrca()
  world.plugin.onPost = () => ({ kind: 'done', id: 'a1', thread: 't1' })
  await write({ id: 'q1' })
  owed = [answerTo('q1', 'A lost index.')]
  host.repliesFilled()
  await expect.poll(() => owed).toEqual([])
  expect(world.plugin.posts).toMatchObject([
    { chat: 'room:1', text: 'A lost index.', replyTo: 'q1' }
  ])
  await write({ id: 'q2', replyTo: { id: 'a1' }, addressed: 'nobody' })
  await write({ id: 'q3', thread: 't1', addressed: 'nobody' })
  expect(new Set(taken.map(({ session }) => session)).size).toBe(1)
  expect(taken).toHaveLength(3)
  owed = [answerTo('q1', 'Fixed now.')]
  host.repliesFilled()
  await expect.poll(() => owed).toEqual([])
  expect(world.plugin.posts[1]).toMatchObject({ thread: 't1', replyTo: 'q3' })
})

it('tells somebody once that they may not ask', async () => {
  await startOrca()
  world.plugin.onPost = () => ({ kind: 'later' })
  await dm({ id: 'q1', sender: BEN })
  await expect.poll(() => world.plugin.posts.length).toBe(1)
  world.plugin.onPost = () => ({ kind: 'done' })
  await dm({ id: 'q2', sender: BEN })
  await expect.poll(() => world.plugin.posts.length).toBe(2)
  await dm({ id: 'q3', sender: BEN })
  await world.passed(0)
  expect(world.plugin.posts).toMatchObject([{ chat: 'dm' }, { chat: 'dm' }])
})

it('goes on treating a group as one when it is called a direct chat later', async () => {
  await startOrca()
  await write({ addressed: 'nobody' })
  await write({ chat: { id: 'room:1', kind: 'direct' }, addressed: 'nobody' })
  expect(taken).toEqual([])
})

it('takes nothing in, sends nothing and writes nothing while the switch is off', async () => {
  const { state } = await startOrca()
  await dm({ id: 'q1' })
  owed = [answerTo('q1', 'hello')]
  await world.quitOrca()
  const before = readFileSync(state, 'utf8')
  vi.resetModules()
  vi.stubEnv('ORCA_CHAT_APP_PLUGINS', '')
  await expect(startOrca()).rejects.toThrow('off')
  expect(world.plugin.tries).toHaveLength(1)
  installed.repliesFilled()
  await world.passed(60_000)
  expect(world.plugin.posts).toEqual([])
  expect(owed).toHaveLength(1)
  expect(readFileSync(state, 'utf8')).toBe(before)
})
