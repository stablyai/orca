import { ACCOUNT_METHODS } from '../../accounts/accounts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import { createClaudeAccountRouting } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import * as routes from '../../../../agent-session/launch/structured-agent-account-route'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
import Database from '../../../../../sqlite/sync-database'
import { LOCAL_CLI_RPC_CALLER, type RpcCallerIdentity } from '../../../callers/rpc-caller-identity'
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
function signedOutTurn(turnId: string, fence: number, keptAccount?: 'signed_out'): string {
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
          agentSessionFailureFact(keptAccount ? 'launchPreparationFailed' : 'notSignedIn', {
            account: 'managed',
            keptAccount
          }),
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

let saved: ReturnType<typeof agentSessionRecordFixture> | undefined
beforeEach(() => {
  saved = undefined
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
      deps: { store: { getRecord: () => saved } },
      reads: { sessionAgent: () => 'claude' },
      historyItem: async (_session: string, itemId: string) => {
        const read = readJournalDomainEntity(scope, { kind: 'item-detail', itemId })
        return read.kind === 'item-detail' ? read.item : null
      },
      journalReads: async () => ({
        itemFence: async () => 1,
        itemLaunchAccount: async (itemId: string) => {
          const read = readJournalDomainEntity(scope, { kind: 'item-launch-account', itemId })
          return read.kind === 'item-launch-account' ? read.account : undefined
        }
      })
    })
  )
})
afterEach(() => {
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

it('returns the kept sign-in account only to the local window and never substitutes a newer move', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kept-row-'))
  const guard = vi
    .spyOn(routes, 'manualAccountMovesEnabled')
    .mockImplementation((p) => p === 'claude')
  const accounts = createClaudeAccountRouting().install(root, () => {
    throw new Error('no launch')
  })
  try {
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'person', keep: true }
    }
    accounts.savedAccount('a')!.signedOutAt = 1
    saved = agentSessionRecordFixture({
      sessionId: SESSION,
      accountHome: accounts.homeA,
      providerHandleChain: [
        {
          linkId: 'link',
          handle: claudeProviderHandle('chat', null),
          origin: 'created',
          mintedAtFence: 1,
          observedAt: 1
        }
      ],
      launchedAccount: { route: 'managed', accountId: 'a', accountHome: accounts.homeA, fence: 1 }
    })
    const line = signedOutTurn('kept', 1, 'signed_out')
    expect(await read(line, { kind: 'desktop' })).toMatchObject({
      result: { launchedAccountId: 'a' }
    })
    expect(await read(line, { kind: 'paired-device', deviceId: 'paired' })).not.toHaveProperty(
      'result.launchedAccountId'
    )
    const targets: unknown[] = []
    const signIn = async (clientKind: 'runtime' | 'mobile', itemId = line) => {
      const client = {
        ...STRUCTURED_CLIENT,
        clientKind,
        caller: { kind: 'paired-device', deviceId: 'paired' }
      }
      return call(
        'accounts.hostSignInStart',
        { provider: 'claude-kept', sessionId: SESSION, itemId },
        client,
        {
          parts: {
            host: {
              getRuntimeId: () => 'runtime',
              accounts: {
                runHostSignIn: async (provider: string, _channel: unknown, id: string) => {
                  targets.push([provider, id])
                  return {}
                }
              }
            }
          }
        },
        ACCOUNT_METHODS
      )
    }
    if (process.platform !== 'win32') {
      expect(await signIn('runtime')).toMatchObject({ ok: true })
      expect(await signIn('mobile')).toMatchObject({ ok: true })
      expect(targets).toEqual([
        ['claude', 'a'],
        ['claude', 'a']
      ])
    }
    targets.length = 0
    const selection = accounts.settings.activeClaudeManagedAccountIdsByRuntime
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = {
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person', keep: true }
    }
    expect(await read(line, { kind: 'desktop' })).toMatchObject({
      result: { launchedAccountId: 'a' }
    })
    if (process.platform !== 'win32') {
      expect(await signIn('mobile')).toMatchObject({ ok: true })
      expect(targets).toEqual([['claude', 'a']])
    }
    accounts.settings.activeClaudeManagedAccountIdsByRuntime = selection
    targets.length = 0
    expect(await signIn('mobile', 'missing')).toMatchObject({ ok: false })
    saved = { ...saved, pendingAccountMove: { accountId: 'b', launchFence: 1 } }
    expect(await signIn('runtime')).toMatchObject({ ok: false })
    expect(targets).toEqual([])
    expect(await read(line, { kind: 'desktop' })).not.toHaveProperty('result.launchedAccountId')
  } finally {
    accounts.uninstall()
    guard.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})
