import { appendFile, mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readCodexChatName } from '../../ai-vault/scanners/codex/session-scanner-codex-title-index'
import { seedTestAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createStructuredAgentSessionProviderNaming } from '../agent-session-wire/providers/structured-agent-session-provider-naming'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { canPublishCodexTitle, syncCodexTitle } from './sync-codex-title'

async function titlePair() {
  const directory = await mkdtemp(join(tmpdir(), 'orca-codex-title-pair-'))
  const index = join(directory, 'session_index.jsonl')
  const sessionId = 'title-pair-chat'
  const thread = 'thread'
  const desktop = (name: string) =>
    appendFile(index, `${JSON.stringify({ id: thread, thread_name: name })}\n`)
  const record = agentSessionRecordFixture({
    sessionId,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: directory },
    conversationName: 'A',
    conversationNameSource: 'user',
    providerHandleChain: [
      {
        linkId: 'link',
        origin: 'adopted',
        mintedAtFence: 1,
        observedAt: 1,
        handle: codexProviderHandle(thread)
      }
    ]
  })
  await desktop('A')
  await seedTestAgentSessionRecordStore(directory, { records: [record] })
  let store = await openTestAgentSessionRecordStore(directory)
  const naming = (afterWrite?: (name: string) => Promise<void>) =>
    createStructuredAgentSessionProviderNaming({
      store,
      logger: { warn() {}, error() {} },
      adapter: {
        async renameProviderSession({ name }) {
          await desktop(name)
          await afterWrite?.(name)
          return true
        }
      }
    })
  return {
    desktop,
    index,
    naming,
    read: () => readCodexChatName(directory, thread),
    record: () => store.getRecord(sessionId)!,
    rename: async (name: string) =>
      (await store.setUserConversationName(sessionId, name, 'rename')).record,
    sync: (choice?: { keep: 'local' | 'external'; token: string }) =>
      syncCodexTitle({ store }, sessionId, choice),
    async reopen() {
      await closeTestAgentSessionDatabase(directory)
      store = await openTestAgentSessionRecordStore(directory)
    },
    async [Symbol.asyncDispose]() {
      await closeTestAgentSessionDatabase(directory)
      await rm(directory, { recursive: true, force: true })
    }
  }
}

it('preserves the first conflicting Desktop title before publishing an explicit rename', async () => {
  await using pair = await titlePair()
  await pair.desktop('B')
  await pair.naming().push(await pair.rename('C'), false, 'A')
  expect(await pair.read()).toBe('B')
  await pair.reopen()
  const conflict = await pair.sync()
  expect(conflict).toMatchObject({ local: 'C', external: 'B' })
  expect(await pair.sync({ token: conflict!.token, keep: 'external' })).toBeNull()
  expect(pair.record().conversationName).toBe('B')
})

it.each(['C', 'B'])(
  'compares Desktop %s with the agreed external title after Keep Orca',
  async (external) => {
    await using pair = await titlePair()
    await pair.sync()
    await pair.rename('B')
    await pair.desktop('C')
    const conflict = await pair.sync()
    await pair.sync({ token: conflict!.token, keep: 'local' })
    expect(pair.record().codexTitleBaseline).toMatchObject({ local: 'B', external: 'C' })
    const next = await pair.rename('D')
    await pair.desktop(external)
    await pair.naming().push(next, false, 'B')
    if (external === 'B') {
      expect(await pair.read()).toBe('B')
      expect(await pair.sync()).toMatchObject({ local: 'D', external: 'B' })
    } else {
      expect(await pair.read()).toBe('D')
      expect(pair.record().codexTitleBaseline).toMatchObject({ local: 'D', external: 'D' })
    }
  }
)

it.each([false, true])(
  'a focus queued inside a rename sees the final pair (competing edit: %s)',
  async (competing) => {
    await using pair = await titlePair()
    await pair.sync()
    const written = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    const naming = pair.naming(async (name) => {
      if (name === 'B') {
        written.resolve()
        await reply.promise
      }
    })
    const done = naming.push(await pair.rename('B'), false, 'A')
    await written.promise
    const focus = pair.sync()
    try {
      void naming.push(await pair.rename('C'), false, 'B')
      if (competing) {
        await pair.desktop('X')
      }
    } finally {
      reply.resolve()
    }
    await done
    if (competing) {
      expect(await focus).toMatchObject({ local: 'C', external: 'X' })
      expect(await pair.read()).toBe('X')
    } else {
      expect(pair.record().codexTitleBaseline).toMatchObject({ local: 'C', external: 'C' })
      expect(await focus).toBeNull()
    }
  }
)

it('distinguishes a temporarily unreadable choice from a resolved conflict', async () => {
  await using pair = await titlePair()
  await pair.sync()
  await pair.rename('B')
  await pair.desktop('C')
  const conflict = await pair.sync()
  await rm(pair.index)
  await mkdir(pair.index)
  await expect(pair.sync({ token: conflict!.token, keep: 'local' })).rejects.toThrow()
  expect(await pair.sync()).toBeUndefined()
  await rmdir(pair.index)
  await pair.desktop('C')
  expect(await pair.sync()).toEqual(conflict)
  await pair.sync({ token: conflict!.token, keep: 'local' })
  expect(await pair.sync()).toBeNull()
})

it('can publish a first name for an unlisted thread once its index is readable', async () => {
  await using pair = await titlePair()
  const next = await pair.rename('New name')
  await rm(pair.index)
  await mkdir(pair.index)
  expect(await canPublishCodexTitle(next, 'A')).toBe(false)
  await rmdir(pair.index)
  await appendFile(pair.index, `${JSON.stringify({ id: 'other', thread_name: 'Other' })}\n`)
  await pair.naming().push(next, false, 'A')
  expect(await pair.read()).toBe('New name')
  expect(pair.record().codexTitleBaseline).toMatchObject({
    local: 'New name',
    external: 'New name'
  })
})
