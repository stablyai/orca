import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/native-chat/input/questions/codex-async-question-input'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { journalDomainDatabasePath } from '../native-chat/agent-session-journal/database/journal-host-database'
import type { JournalSqlDatabase } from '../native-chat/agent-session-journal/database/journal-sql-database'
import { SqlAgentSessionJournal } from '../native-chat/agent-session-journal/journal-sql-store'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import Database from '../sqlite/sync-database'
import {
  pendingAsyncQuestionPrompt,
  warmCloudAsyncQuestions
} from './external-conversation-async-questions'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'

const WORKSPACE_ID = folderWorkspaceKey('warm-folder')
const QUIET = ['quiet-1', 'quiet-2', 'quiet-3', 'quiet-4', 'quiet-5', 'quiet-6']
const LINKED = [...QUIET, 'answered', 'open-last']

let root: string
let journalDatabase: JournalSqlDatabase

async function writeChat(sessionId: string, asks: boolean, reply?: string): Promise<void> {
  const journal = await SqlAgentSessionJournal.open({
    database: journalDatabase,
    identity: {
      sessionId,
      workspaceId: WORKSPACE_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'codex',
      providerHandle: codexProviderHandle(`thread-${sessionId}`)
    },
    now: () => 2_000
  })
  const write = (id: string, role: 'user' | 'assistant', text: string, ask = false) =>
    journal.appendItem(
      { provider: 'orca', clientMessageId: id },
      {
        kind: 'message',
        role,
        blocks: [
          { type: 'text', text },
          ...(ask
            ? [
                {
                  type: 'tool-call' as const,
                  name: CODEX_ASYNC_QUESTION_TOOL,
                  callId: `call-${id}`,
                  input: { questions: [{ title: text, options: ['Red', 'Blue'] }] }
                }
              ]
            : [])
        ]
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await write(`${sessionId}-1`, 'assistant', 'Which color?', asks)
  if (reply) {
    await write(`${sessionId}-2`, 'user', reply)
  }
  await journal.close()
}

/** Warms a chat host fresh from a restart; returns the chats read and the questions restored. */
async function warm(): Promise<{ read: string[]; restored: string[] }> {
  const folder = {
    id: 'warm-folder',
    externalConversations: LINKED.map((sessionId, index) => ({
      source: 'slack' as const,
      externalId: `T1:C1:1700.${index}:U1`,
      paneKey: chatPaneKey(sessionId),
      sessionId,
      agent: 'codex' as const,
      createdAt: 1_000
    }))
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: () => folder,
    updateFolderWorkspace: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore reads only the stored fence, the journal and that no chat is live.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) }, journalDatabase },
    readStatusSummary: () => undefined,
    publishedWork: () => undefined
  } as unknown as ConversationChat
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore asks the host only for its chat.
  const host = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
  } as unknown as ExternalConversationHost
  const point = vi.spyOn(journalDatabase.readers, 'point')
  await warmCloudAsyncQuestions(host, store, new AbortController().signal)
  return {
    read: point.mock.calls.map(([request]) => request.sessionId).sort(),
    restored: LINKED.filter((sessionId) => pendingAsyncQuestionPrompt(chat, sessionId))
  }
}

describe('restoring open questions after a restart', () => {
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-question-warm-'))
    journalDatabase = await openTestAgentSessionDatabase(root)
    for (const sessionId of QUIET) {
      await writeChat(sessionId, false)
    }
    await writeChat('answered', true, 'Red')
    await writeChat('open-last', true)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await closeTestAgentSessionDatabase(root)
    rmSync(root, { recursive: true, force: true })
  })

  it('reads only the chats that ever asked a question', async () => {
    expect(await warm()).toEqual({ read: ['answered', 'open-last'], restored: ['open-last'] })
  })

  it('reads every linked chat when the journal has no question index', async () => {
    const db = new Database(journalDomainDatabasePath(root))
    db.exec('DROP INDEX journal_items_async_question')
    db.close()
    expect(await warm()).toEqual({ read: [...LINKED].sort(), restored: ['open-last'] })
  })

  it('reads every linked chat when the lookup fails', async () => {
    vi.spyOn(journalDatabase.readers, 'database').mockRejectedValueOnce(new Error('disk I/O error'))
    expect(await warm()).toEqual({ read: [...LINKED].sort(), restored: ['open-last'] })
  })
})
