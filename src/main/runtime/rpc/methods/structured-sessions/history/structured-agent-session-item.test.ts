import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { runJournalTransaction } from '../../../../../native-chat/agent-session-journal/database/journal-database'
import { migrateJournalDomainSchema } from '../../../../../native-chat/agent-session-journal/database/journal-domain-migrations'
import { readJournalDomainEntity } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-domain-entity-read'
import { applyJournalDomainItem } from '../../../../../native-chat/agent-session-journal/items/journal-domain-item'
import { JournalSqlScope } from '../../../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { installClaudeAccountPins } from '../../../../../claude-accounts/profiles/routing/claude-account-pins'
import Database from '../../../../../sqlite/sync-database'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../callers/rpc-caller-identity'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_ITEM_METHODS } from './structured-agent-session-item'

const target = { sessionId: SESSION, epoch: 'epoch-1' }
const identity = (turnId: string) => ({
  provider: 'codex' as const,
  threadId: 't-1',
  turnId,
  ordinal: 0
})
let db: Database.Database

function launchedOn(accountId: string, fence: number): void {
  db.prepare(
    `INSERT INTO agent_session_records(session_id, record_json) VALUES(?, ?)
     ON CONFLICT(session_id) DO UPDATE SET record_json = excluded.record_json`
  ).run(
    SESSION,
    JSON.stringify({
      launchedAccount: {
        fence,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: `/seeded/${accountId}` },
        accountId,
        route: 'managed'
      }
    })
  )
}

/** A turn at `fence` that ended signed out; answers the failure line's item id. */
function signedOutTurn(turnId: string, fence: number): string {
  const line = identity(`${turnId}-failure`)
  const write = (key: ReturnType<typeof identity>, body: AgentJournalItemBody, turn?: string) =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: key,
        body,
        options: {
          fence,
          turnScope: turn ? { kind: 'turn', turnItemId: turn } : { kind: 'thread' },
          observedAt: 1
        }
      },
      1
    )
  runJournalTransaction(db, () => {
    write(identity(turnId), { kind: 'turn', turnId, state: 'completed', outcome: 'failure' })
    write(
      line,
      {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(
          agentSessionFailureFact('notSignedIn', { account: 'managed' }),
          {
            surface: 'row'
          }
        )
      },
      agentJournalItemKey(identity(turnId))
    )
  })
  return agentJournalItemKey(line)
}

beforeEach(() => {
  db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence)
     VALUES('ws-1', ?, ?, 0, 1)`
  ).run(target.sessionId, target.epoch)
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  setStructuredAgentSessionHost(
    Object.assign(hostStub(), {
      reads: { sessionAgent: () => 'claude' },
      deps: {
        store: {
          getRecord: () => ({
            sessionId: SESSION,
            provider: 'claude',
            location: { workspaceId: 'bot-home', wslDistro: null }
          })
        }
      },
      historyItem: async (_session: string, itemId: string) => {
        const read = readJournalDomainEntity(scope, { kind: 'item-detail', itemId })
        return read.kind === 'item-detail' ? read.item : null
      },
      journalReads: async () => ({
        itemLaunchAccount: async (itemId: string) => {
          const read = readJournalDomainEntity(scope, { kind: 'item-launch-account', itemId })
          return read.kind === 'item-launch-account' ? read.account : undefined
        }
      })
    })
  )
})
afterEach(() => {
  installClaudeAccountPins(undefined)
  clearStructuredHostStub()
  db.close()
})

async function read(itemId: string, caller: RpcCallerIdentity | undefined) {
  const client = { ...STRUCTURED_CLIENT, ...(caller ? { caller } : {}) }
  const reply = await call('agentSession.item', { sessionId: SESSION, itemId }, client, {}, [
    ...STRUCTURED_AGENT_SESSION_ITEM_METHODS
  ])
  expect(reply).toMatchObject({ ok: true, result: { item: { itemId } } })
  return reply
}

it("never sends the account id past this computer's own window", async () => {
  launchedOn('acct-a', 1)
  const line = signedOutTurn('turn-1', 1)
  for (const caller of [
    undefined,
    LOCAL_CLI_RPC_CALLER,
    { kind: 'paired-device', deviceId: 'device-1' } as const
  ]) {
    expect(JSON.stringify(await read(line, caller))).not.toContain('acct-a')
  }
})

it("names the account the chat is pinned to now, only to this computer's window", async () => {
  launchedOn('acct-a', 1)
  const line = signedOutTurn('turn-1', 1)
  const pinned = 'result.pinnedAccountId'
  expect(await read(line, DESKTOP_RPC_CALLER)).not.toHaveProperty(pinned)
  // The bot moved to another account after this turn failed.
  installClaudeAccountPins({ bot: (workspaceId) => (workspaceId === 'bot-home' ? 'acct-b' : null) })
  expect(await read(line, DESKTOP_RPC_CALLER)).toMatchObject({
    result: { launchedAccountId: 'acct-a', pinnedAccountId: 'acct-b' }
  })
  expect(JSON.stringify(await read(line, LOCAL_CLI_RPC_CALLER))).not.toContain('acct-b')
  // A chat started with `--account`, as a pinned bot's worker is bound.
  installClaudeAccountPins({
    bot: () => null,
    launch: (sessionId) => (sessionId === SESSION ? 'acct-a' : null)
  })
  expect(await read(line, DESKTOP_RPC_CALLER)).toHaveProperty(pinned, 'acct-a')
})
