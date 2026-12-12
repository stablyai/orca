import { createStructuredAgentSessionProviderNaming } from '../agent-session-wire/providers/structured-agent-session-provider-naming'
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as titleIndex from '../../ai-vault/scanners/codex/session-scanner-codex-title-index'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { canPublishCodexTitle, syncCodexTitle } from './sync-codex-title'

it('commits each observed title pair on its own chat, including a choice that leaves the names different', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-codex-titles-'))
  const home = join(directory, 'codex')
  const index = join(home, 'session_index.jsonl')
  const sid = 'orca-chat'
  const thread = 'codex-thread'
  const external = (name: string) =>
    appendFile(index, `${JSON.stringify({ id: thread, thread_name: name })}\n`)
  const record = agentSessionRecordFixture({
    sessionId: sid,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: home },
    conversationName: 'Automatic Orca title',
    providerHandleChain: [
      {
        linkId: 'original',
        origin: 'adopted',
        mintedAtFence: 1,
        observedAt: 1,
        handle: codexProviderHandle(thread)
      }
    ]
  })
  try {
    await mkdir(home)
    const legacy = agentSessionRecordFixture({
      ...record,
      sessionId: 'legacy-chat',
      lease: { ...record.lease, sessionId: 'legacy-chat' },
      conversationName: 'My existing name',
      conversationNameSource: 'user',
      accountHome: { variable: 'CODEX_HOME', path: join(directory, 'another-account') }
    })
    await seedTestAgentSessionRecordStore(directory, { records: [record, legacy] })
    let store = await openTestAgentSessionRecordStore(directory)
    const sync = () => syncCodexTitle({ store }, sid)
    const name = () => store.getRecord(sid)?.conversationName
    const local = (title: string) => store.setUserConversationName(sid, title, 'rename')
    expect(await sync()).toBeUndefined()
    expect(name()).toBe('Automatic Orca title')
    await external('Original Codex title')
    await mkdir(join(directory, 'another-account'))
    await appendFile(
      join(directory, 'another-account', 'session_index.jsonl'),
      JSON.stringify({ id: thread, thread_name: 'Other account title' })
    )
    expect(await syncCodexTitle({ store }, legacy.sessionId)).toBeNull()
    expect(store.getRecord(legacy.sessionId)?.conversationName).toBe('My existing name')
    expect(store.getRecord(legacy.sessionId)?.codexTitleBaseline).toMatchObject({
      local: 'My existing name',
      external: 'Other account title'
    })
    await sync()
    expect(name()).toBe('Original Codex title')
    await external('orca-use')
    await appendFile(index, `${JSON.stringify({ id: sid, thread_name: 'Another thread' })}\n`)
    await sync()
    expect(name()).toBe('orca-use')
    await local('Only Orca changed')
    expect(await sync()).toBeNull()
    expect(name()).toBe('Only Orca changed')
    await external('Competing desktop title')
    const changed = await sync()
    expect(changed).toMatchObject({
      local: 'Only Orca changed',
      external: 'Competing desktop title'
    })
    await external('orca-use')
    await expect(
      syncCodexTitle({ store }, sid, { token: changed!.token, keep: 'external' })
    ).rejects.toThrow('conflict has changed')
    expect(store.getRecord(sid)?.codexTitleBaseline).toMatchObject({
      local: 'orca-use',
      external: 'orca-use'
    })
    await local('Same title')
    await external('Same title')
    expect(await sync()).toBeNull()
    expect(name()).toBe('Same title')

    for (const keep of ['local', 'external'] as const) {
      const orcaName = `Orca ${keep}`
      const desktopName = `Codex ${keep}`
      const revised = `Codex revised ${keep}`
      await external(desktopName)
      const prior = name()
      await local(orcaName)
      expect(await canPublishCodexTitle(store.getRecord(sid)!, prior)).toBe(false)
      const stale = await sync()
      expect(stale).toMatchObject({ local: orcaName, external: desktopName })
      await external(revised)
      const conflict = await syncCodexTitle({ store }, sid, { token: stale!.token, keep })
      expect(conflict).toMatchObject({ local: orcaName, external: revised })
      const before = await readFile(index, 'utf8')
      expect(await syncCodexTitle({ store }, sid, { token: conflict!.token, keep })).toBeNull()
      const chosen = keep === 'local' ? 'Orca local' : 'Codex revised external'
      expect(name()).toBe(chosen)
      expect(await sync()).toBeNull()
      await closeTestAgentSessionDatabase(directory)
      store = await openTestAgentSessionRecordStore(directory)
      expect(await sync()).toBeNull()
      expect(name()).toBe(chosen)
      expect(await readFile(index, 'utf8')).toBe(before)
    }
  } finally {
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})

it.each([true, false])(
  'imports the next desktop title after a confirmed publish (baseline: %s)',
  async (seedBaseline) => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-codex-publish-'))
    const sessionId = 'orca-session'
    const thread = 'provider-thread'
    const index = join(directory, 'session_index.jsonl')
    const external = (title: string) =>
      appendFile(index, `${JSON.stringify({ id: thread, thread_name: title })}\n`)
    const record = agentSessionRecordFixture({
      sessionId,
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: directory },
      providerHandleChain: [
        {
          linkId: 'original',
          origin: 'adopted',
          mintedAtFence: 1,
          observedAt: 1,
          handle: codexProviderHandle(thread)
        }
      ],
      conversationName: 'A',
      conversationNameSource: 'user'
    })
    try {
      await external('A')
      await seedTestAgentSessionRecordStore(directory, { records: [record] })
      let store = await openTestAgentSessionRecordStore(directory)
      const sync = () => syncCodexTitle({ store }, sessionId)
      if (seedBaseline) {
        await sync()
      }
      const createNaming = (
        renameProviderSession: NonNullable<
          Parameters<
            typeof createStructuredAgentSessionProviderNaming
          >[0]['adapter']['renameProviderSession']
        >
      ) =>
        createStructuredAgentSessionProviderNaming({
          store,
          logger: { warn() {}, error() {} },
          adapter: { renameProviderSession }
        })
      const baseline = store.getRecord(sessionId)?.codexTitleBaseline
      const renamed = await store.setUserConversationName(sessionId, 'B', 'rename')
      for (const error of [
        null,
        new Error('request timed out'),
        new DOMException('cancelled', 'AbortError')
      ]) {
        await createNaming(async () => {
          if (error) {
            throw error
          }
        }).push(renamed.record, false, 'A')
        expect(store.getRecord(sessionId)?.codexTitleBaseline).toEqual(baseline)
      }

      const started = Promise.withResolvers<void>()
      const reply = Promise.withResolvers<true>()
      const delayed = createNaming(() => {
        started.resolve()
        return reply.promise
      }).push(renamed.record, false, 'A')
      await started.promise
      await store.setUserConversationName(sessionId, 'Newer name', 'rename')
      const latest = await store.setUserConversationName(sessionId, 'B', 'rename')
      reply.resolve(true)
      await delayed
      expect(store.getRecord(sessionId)?.codexTitleBaseline).toEqual(baseline)

      await createNaming(async ({ providerSessionId, name }) => {
        expect(providerSessionId).toBe(thread)
        await external(name)
        return true
      }).push(latest.record, false, 'A')
      expect(store.getRecord(sessionId)?.codexTitleBaseline).toMatchObject({
        local: 'B',
        external: 'B'
      })
      expect((await readFile(index, 'utf8')).trim().split('\n').at(-1)).toContain(
        '"thread_name":"B"'
      )
      await closeTestAgentSessionDatabase(directory)
      store = await openTestAgentSessionRecordStore(directory)
      await external('C')
      expect({
        conflict: await sync(),
        title: store.getRecord(sessionId)?.conversationName
      }).toEqual({
        conflict: null,
        title: 'C'
      })
    } finally {
      await closeTestAgentSessionDatabase(directory)
      await rm(directory, { recursive: true, force: true })
    }
  }
)

it('publishes the latest coalesced rename after a transient read and a lost provider reply', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-codex-coalesce-'))
  const thread = 'provider-thread'
  const external = (name: string) =>
    appendFile(
      join(directory, 'session_index.jsonl'),
      `${JSON.stringify({ id: thread, thread_name: name })}\n`
    )
  const record = agentSessionRecordFixture({
    sessionId: 'coalesced-chat',
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: directory },
    providerHandleChain: [
      {
        linkId: 'original',
        origin: 'adopted',
        mintedAtFence: 1,
        observedAt: 1,
        handle: codexProviderHandle(thread)
      }
    ],
    conversationName: 'A',
    conversationNameSource: 'user'
  })
  try {
    await external('A')
    await seedTestAgentSessionRecordStore(directory, { records: [record] })
    const store = await openTestAgentSessionRecordStore(directory)
    await syncCodexTitle({ store }, record.sessionId)
    const applied = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    const naming = createStructuredAgentSessionProviderNaming({
      store,
      logger: { warn() {}, error() {} },
      adapter: {
        async renameProviderSession({ name }) {
          await external(name)
          if (name === 'B') {
            applied.resolve()
            await reply.promise
            throw new Error('request timed out')
          }
          return true
        }
      }
    })
    const rename = async (name: string) =>
      (await store.setUserConversationName(record.sessionId, name, 'rename')).record
    vi.spyOn(titleIndex, 'readCodexChatName').mockResolvedValueOnce(null)
    const done = naming.push(await rename('B'), false, 'A')
    await Promise.race([
      applied.promise,
      done.then(() => {
        throw new Error('B was never published')
      })
    ])
    void naming.push(await rename('C'), false, 'B')
    void naming.push(await rename('D'), false, 'C')
    reply.resolve()
    await done
    expect(await titleIndex.readCodexChatName(directory, thread)).toBe('D')
    expect(store.getRecord(record.sessionId)?.codexTitleBaseline).toMatchObject({
      local: 'D',
      external: 'D'
    })
  } finally {
    vi.restoreAllMocks()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
