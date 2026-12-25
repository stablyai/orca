import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { createStructuredChatNamingHandler } from '../../../native-chat/structured-chat-naming'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../records/agent-session-record-store-test-harness'
import { adoptCodexThreadNames } from './codex-thread-name-adoption'

it('adopts each Codex rename once, and never over a name the user gave or a fork inherited', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-names-'))
  const renameInCodex = (id: string, name: string) =>
    appendFile(join(home, 'session_index.jsonl'), `${JSON.stringify({ id, thread_name: name })}\n`)
  const forkedFrom: AgentSessionRecord['forkedFrom'] = {
    sessionId: 'chat-auto',
    itemId: 'item-1',
    childBoundary: { kind: 'start' }
  }
  const chat = (
    sessionId: string,
    thread: string,
    rest: Pick<AgentSessionRecord, 'conversationName' | 'conversationNameSource' | 'forkedFrom'>,
    origin: 'adopted' | 'created' = 'adopted'
  ) =>
    agentSessionRecordFixture({
      sessionId,
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: home },
      providerHandleChain: [
        {
          linkId: thread,
          origin,
          mintedAtFence: 1,
          observedAt: 1,
          handle: codexProviderHandle(thread)
        }
      ],
      ...rest
    })
  try {
    await seedTestAgentSessionRecordStore(home, {
      records: [
        chat('chat-auto', 'thread-a', { conversationName: 'Atlas planning' }),
        chat('chat-mine', 'thread-b', {
          conversationName: 'My name',
          conversationNameSource: 'user'
        }),
        chat('chat-fork', 'thread-c', { conversationName: 'Name in Orca', forkedFrom }),
        // A cleared or portable fork runs a thread of its own, which inherits no name.
        chat(
          'chat-fork-own-thread',
          'thread-d',
          { conversationName: 'Name in Orca', forkedFrom },
          'created'
        )
      ]
    })
    const store = await openTestAgentSessionRecordStore(home)
    const conversationNaming = createStructuredChatNamingHandler({
      getStore: () => store,
      getSettings: () => ({}),
      readFirstPrompt: async () => '',
      readJournalFirstPrompt: async () => '',
      workerTaskTitle: () => null,
      generate: async () => null,
      onNamed: () => {},
      logger: { warn: () => {}, error: () => {} }
    })
    const read = () =>
      adoptCodexThreadNames({ store, conversationNaming }, [
        'chat-auto',
        'chat-mine',
        'chat-fork',
        'chat-fork-own-thread'
      ])
    const nameOf = (sessionId: string) => store.getRecord(sessionId)?.conversationName

    await renameInCodex('thread-a', 'Atlas release checklist')
    await renameInCodex('thread-b', 'Renamed in Codex')
    await renameInCodex('thread-c', "The source's Codex name")
    await renameInCodex('thread-d', 'Fork renamed in Codex')
    await read()
    expect([nameOf('chat-auto'), nameOf('chat-mine')]).toEqual([
      'Atlas release checklist',
      'My name'
    ])
    expect(nameOf('chat-fork')).toBe('Name in Orca')
    expect(nameOf('chat-fork-own-thread')).toBe('Fork renamed in Codex')

    // The write Regenerate name makes.
    await store.compareAndSetConversationName('chat-auto', 'Regenerated', undefined, null)
    await read()
    expect(nameOf('chat-auto')).toBe('Regenerated')

    await renameInCodex('thread-a', 'Atlas launch')
    await renameInCodex('thread-c', 'Fork launch')
    await read()
    expect(nameOf('chat-auto')).toBe('Atlas launch')
    expect(nameOf('chat-fork')).toBe('Fork launch')
  } finally {
    await closeTestAgentSessionDatabase(home)
    await rm(home, { recursive: true, force: true })
  }
})
