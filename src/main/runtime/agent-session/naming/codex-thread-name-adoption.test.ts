import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createStructuredChatNamingHandler } from '../../../native-chat/structured-chat-naming'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { seedTestAgentSessionRecordStore } from '../records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../records/agent-session-record-store-test-harness'
import { adoptCodexThreadNames } from './codex-thread-name-adoption'

it('adopts each Codex rename once, and never over a name the user gave the chat', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-names-'))
  const renameInCodex = (id: string, name: string) =>
    appendFile(join(home, 'session_index.jsonl'), `${JSON.stringify({ id, thread_name: name })}\n`)
  const chat = (
    sessionId: string,
    thread: string,
    name: { conversationName: string; conversationNameSource?: 'user' }
  ) =>
    agentSessionRecordFixture({
      sessionId,
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: home },
      providerHandleChain: [
        {
          linkId: thread,
          origin: 'adopted',
          mintedAtFence: 1,
          observedAt: 1,
          handle: codexProviderHandle(thread)
        }
      ],
      ...name
    })
  try {
    await seedTestAgentSessionRecordStore(home, {
      records: [
        chat('chat-auto', 'thread-a', { conversationName: 'Atlas planning' }),
        chat('chat-mine', 'thread-b', {
          conversationName: 'My name',
          conversationNameSource: 'user'
        })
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
      adoptCodexThreadNames({ store, conversationNaming }, ['chat-auto', 'chat-mine'])
    const nameOf = (sessionId: string) => store.getRecord(sessionId)?.conversationName

    await renameInCodex('thread-a', 'Atlas release checklist')
    await renameInCodex('thread-b', 'Renamed in Codex')
    await read()
    expect([nameOf('chat-auto'), nameOf('chat-mine')]).toEqual([
      'Atlas release checklist',
      'My name'
    ])

    // The write Regenerate name makes.
    await store.compareAndSetConversationName('chat-auto', 'Regenerated', undefined, null)
    await read()
    expect(nameOf('chat-auto')).toBe('Regenerated')

    await renameInCodex('thread-a', 'Atlas launch')
    await read()
    expect(nameOf('chat-auto')).toBe('Atlas launch')
  } finally {
    await closeTestAgentSessionDatabase(home)
    await rm(home, { recursive: true, force: true })
  }
})
