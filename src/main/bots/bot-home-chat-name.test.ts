import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createStructuredChatNamingHandler } from '../native-chat/structured-chat-naming'
import type { AgentSessionForkedFrom } from '../../shared/agent-session/lifecycle/records/agent-session-forked-from'
import { releaseReplacedHomes, type BotHomeHost } from './bot-home-chat-name'

const HOME = '00000000-0000-4000-8000-0000000003e5'
const CONTINUED = '00000000-0000-4000-8000-000000005098'
const REPLACED = '00000000-0000-4000-8000-00000000050d'
const FORK = '00000000-0000-4000-8000-00000000f0c4'
const SIDE = '00000000-0000-4000-8000-00000000051d'
const LOCATION = {
  ...HOST_TEST_LOCATION,
  workspaceId: 'folder:home',
  workspaceKind: 'folder' as const
}

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const bot = makeTestBot({ id: 'bot-1', chatSessionId: HOME, folderWorkspaceId: 'home' })

/** A bot home holding its Home, an older build's continuation titled Home, a replaced Home, a fork
 *  of Home and a side chat; the real record store answers every name write. */
async function botHome() {
  const running = await createQueuedMessageTestRig({ sessionId: HOME, location: LOCATION })
  rig = running
  const { store } = running
  for (const sessionId of [CONTINUED, REPLACED, FORK, SIDE]) {
    const attached = await running.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` },
        location: LOCATION
      })
    )
    expect(attached).toMatchObject({ ok: true })
  }
  const autoName = (sessionId: string, name: string) =>
    store.compareAndSetConversationName(
      sessionId,
      name,
      store.getRecord(sessionId)?.conversationName ?? null,
      store.getRecord(sessionId)?.providerContextBoundary?.operationId ?? null
    )
  await store.setUserConversationName(HOME, 'Home', 'rename')
  await store.setUserConversationName(REPLACED, 'Home', 'rename')
  await autoName(CONTINUED, 'Home')
  await autoName(FORK, 'Home')
  await autoName(SIDE, 'Plan the release')
  const onNamed = vi.fn()
  const naming = createStructuredChatNamingHandler({
    getStore: () => store,
    getSettings: () => ({}),
    readFirstPrompt: async () => '',
    readJournalFirstPrompt: async () => '',
    workerTaskTitle: () => null,
    generate: async () => null,
    onNamed,
    logger: createStructuredAgentSessionLogger()
  })
  // Older builds forked Home with its name; the fork mark is all the sweep reads of it.
  const fork: AgentSessionForkedFrom = {
    sessionId: HOME,
    itemId: 'i1',
    childBoundary: { kind: 'start' }
  }
  const markFork = <T extends { sessionId: string }>(record: T): T =>
    record.sessionId === FORK ? { ...record, forkedFrom: fork } : record
  const host: BotHomeHost = {
    setUserConversationName: async (sessionId, name, write) => {
      await store.setUserConversationName(sessionId, name, write)
      return null
    },
    isSessionTabVisible: () => false,
    setSessionTabVisibility: async () => {},
    deps: {
      store: {
        listConversations: store.listConversations,
        lineageRevision: store.lineageRevision,
        compareAndSetConversationName: store.compareAndSetConversationName,
        conversationsKeyedBy: (...keyed) => store.conversationsKeyedBy(...keyed).map(markFork)
      },
      conversationNaming: naming
    }
  }
  const name = (sessionId: string) => store.getRecord(sessionId)?.conversationName
  const source = (sessionId: string) => store.getRecord(sessionId)?.conversationNameSource
  return { store, host, onNamed, name, source, autoName }
}

it('renames an automatic Home left by a hand-off as a continued chat and retitles it live, once', async () => {
  const { host, onNamed, name, source } = await botHome()
  await releaseReplacedHomes(host, bot)

  expect(name(CONTINUED)).toBe('Continued chat')
  expect(source(CONTINUED)).toBeUndefined()
  expect(onNamed.mock.calls).toEqual([['folder:home', CONTINUED]])
  // The replaced Home gives its user name up, as before; the Home, the fork and the side chat keep theirs.
  expect(source(REPLACED)).toBeUndefined()
  expect(name(REPLACED)).not.toBe('Home')
  expect([name(HOME), source(HOME)]).toEqual(['Home', 'user'])
  expect(name(FORK)).toBe('Home')
  expect(name(SIDE)).toBe('Plan the release')

  onNamed.mockClear()
  await releaseReplacedHomes(host, bot)
  expect(onNamed).not.toHaveBeenCalled()
  expect(name(CONTINUED)).toBe('Continued chat')
  expect(name(FORK)).toBe('Home')
})

it('keeps a rename made since and publishes nothing', async () => {
  const { store, host, onNamed, name } = await botHome()
  await store.setUserConversationName(CONTINUED, 'Mine', 'rename')
  // Older snapshots still read Home: the store's name-if-current refuses the write.
  const snapshot = store
    .listConversations()
    .map((record) =>
      record.sessionId === CONTINUED
        ? { ...record, conversationName: 'Home', conversationNameSource: undefined }
        : record
    )
  host.deps.store.conversationsKeyedBy = () => snapshot
  await releaseReplacedHomes(host, bot)
  expect(name(CONTINUED)).toBe('Mine')
  expect(onNamed).not.toHaveBeenCalledWith('folder:home', CONTINUED)
})

it('refuses a newer automatic name or a changed context and publishes nothing', async () => {
  const { store, host, onNamed, name, autoName } = await botHome()
  const stale = store.listConversations()
  await autoName(CONTINUED, 'Something else')
  host.deps.store.conversationsKeyedBy = () => stale
  await releaseReplacedHomes(host, bot)
  expect(name(CONTINUED)).toBe('Something else')

  await autoName(CONTINUED, 'Home')
  const otherContext = store.listConversations().map((record) =>
    record.sessionId === CONTINUED
      ? {
          ...record,
          providerContextBoundary: { operationId: 'op-elsewhere', afterFence: 0, clearedAt: 0 }
        }
      : record
  )
  host.deps.store.conversationsKeyedBy = () => otherContext
  await releaseReplacedHomes(host, bot)
  expect(name(CONTINUED)).toBe('Home')
  expect(onNamed).not.toHaveBeenCalledWith('folder:home', CONTINUED)
})

it('logs a failed write and goes on without publishing', async () => {
  const { host, onNamed, name } = await botHome()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  host.deps.store.compareAndSetConversationName = async () => {
    throw new Error('disk full')
  }
  await releaseReplacedHomes(host, bot)
  expect(warn).toHaveBeenCalledWith('[bots] renaming a continued chat failed:', expect.any(Error))
  expect(name(CONTINUED)).toBe('Home')
  expect(name(REPLACED)).not.toBe('Home')
  expect(onNamed).not.toHaveBeenCalledWith('folder:home', CONTINUED)
  warn.mockRestore()
})

it('leaves an automatic Home alone on a host without name-if-current writes', async () => {
  const { host, onNamed, name } = await botHome()
  delete host.deps.store.compareAndSetConversationName
  delete host.deps.conversationNaming
  await releaseReplacedHomes(host, bot)
  expect(name(CONTINUED)).toBe('Home')
  expect(onNamed).not.toHaveBeenCalledWith('folder:home', CONTINUED)
})
