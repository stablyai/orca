import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const journal = vi.hoisted((): { items: unknown[] } => ({ items: [] }))
vi.mock('../bots/chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === 'session-bot1' ? { id: 'bot1', name: 'Reviewer' } : null
}))
vi.mock('../bots/chats/bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items: journal.items, submissions: [] } })
    })
  })
}))

import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import { findLink, writeLink } from '../external-conversations/external-conversation-links'
import { replyTargetOf } from '../external-conversations/external-conversation-types'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { CONNECTOR_LEAVE_THREAD_METHOD } from '../runtime/rpc/methods/connectors/connector-leave-thread'

const THREAD = 'T1:C1:1800000000.000100'
const TURN_ID = 1_800_000_000_300

let orchestration: OrchestrationDb

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-opaque-slack-place-'))
  orchestration = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
  journal.items = []
})

afterEach(async () => {
  orchestration.close()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function seedLink(
  store: ReturnType<typeof createStore>,
  worktreeId: string,
  key: ConnectorConversation,
  id: string,
  extra: Partial<Parameters<typeof writeLink>[2]> = {}
) {
  writeLink(
    store,
    { worktreeId, sshHostId: null },
    {
      ...key,
      sessionId: `session-${id}`,
      agent: 'claude',
      paneKey: `pane-${id}`,
      bot: { kind: 'bot', botId: 'bot1' },
      createdAt: 1,
      ...extra
    }
  )
}

async function botHome() {
  const store = createStore()
  const group = store.createProjectGroup({
    name: 'Bots',
    parentPath: testState.dir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: testState.dir
  })
  await store.flushPendingOrThrowAsync()
  return { store, worktreeId: folderWorkspaceKey(folder.id) }
}

const leave = (store: ReturnType<typeof createStore>, key: ConnectorConversation) => {
  const linked = findLink(store, key)
  const target = linked ? replyTargetOf(linked, TURN_ID) : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: leaving reads only these runtime fields.
  const ctx = {
    orchestrationCaller: { sessionId: 'session-bot1' },
    runtime: {
      parts: {
        bots: {
          lookAround: { botOfReplyOnly: () => null, botOfLook: () => null },
          getConnectorCloud: () => ({ cloudFeatures: () => new Set(['sends.mentioned']) }),
          getExternalConversationSeam: () => ({
            replyTarget: () => target,
            queued: async (_k: unknown, work: (signal: AbortSignal) => Promise<unknown>) => {
              await work(new AbortController().signal)
              return undefined
            }
          }),
          records: { enabled: () => true }
        },
        host: {
          requireStore: () => store
        }
      }
    }
  } as unknown as Parameters<typeof CONNECTOR_LEAVE_THREAD_METHOD.handler>[1]
  return CONNECTOR_LEAVE_THREAD_METHOD.handler({ sessionId: 'session-bot1' }, ctx)
}

describe('automation-adopted opaque Slack threads', () => {
  it('refuses non-bot 3-segment links, DMs, and opaque links without slackPlace', async () => {
    const { store, worktreeId } = await botHome()
    const cases: ConnectorConversation[] = [
      { source: 'slack', externalId: THREAD },
      { source: 'slack', externalId: 'T1:D1:D1:U0BOT' },
      { source: 'slack', externalId: 'trigger:noplace' }
    ]
    for (const [index, key] of cases.entries()) {
      seedLink(store, worktreeId, key, `refuse-${index}`, { sessionId: 'session-bot1' })
      await expect(leave(store, key)).rejects.toMatchObject({ code: 'not_a_thread' })
    }
  })
})
