import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { packChat } from '../../native-chat/agent-session-journal/forks/chat-move-file'
import { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-sql-store'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
import { chatPaused } from '../chats/bot-paused-mail'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'

const NOW = 1_800_000_000_000

async function restingChat(root: string, sessionId: string, workspaceId: string) {
  const store = await openTestAgentSessionRecordStore(root)
  const { record } = await store.reserveOwner({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId,
      workspaceKind: 'folder'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: 'spawn',
    claimKeyId: 'key',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: { callerKey: 'client', operationId: `${NOW}-${'1'.repeat(32)}`, fingerprint: 'fp' },
    now: NOW
  })
  const fence = record.lease.runtimeFence
  const process = { hostId: 'local', pid: 4001, processStartTimeMs: NOW, spawnToken: 'spawn' }
  await store.commitProcessIdentity({ sessionId, fence, process, now: NOW })
  const handle = claudeProviderHandle('provider', null)
  await store.proveOwner({
    sessionId,
    fence,
    link: { linkId: 'link', handle, origin: 'created', mintedAtFence: fence, observedAt: NOW },
    launchAccount: { kind: 'untracked' },
    now: NOW
  })
  const journal = await SqlAgentSessionJournal.open({
    database: await openTestAgentSessionDatabase(root),
    identity: { sessionId, workspaceId, hostId: 'local', agent: 'claude', providerHandle: handle },
    now: () => NOW
  })
  await journal.appendItem(
    { provider: 'claude', sessionId, uuid: 'first' },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hello' }] },
    { fence, ownerFence: fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.close()
  await store.evictProvenDeadOwner({
    sessionId,
    expectedFence: fence,
    probe: { outcome: 'pid-absent' },
    now: NOW
  })
  return store
}

// A chat that stays locked after the move was called off can never be written to again.
it('a move that ends in the app ends the locks of the chats of the bot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-departed-chats-'))
  installFakeAppEnvironment({ getPath: () => root })
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
    const runtime = new OrcaRuntimeService(store)
    const { records } = runtime.parts.bots
    const bot = await records.create({ name: 'Scout', agent: 'claude' })
    const chats = await restingChat(root, 'chat-one', `folder:${bot.folderWorkspaceId}`)
    const move = {
      moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
      installationId: await loadOrCreateHostInstallationId(root),
      targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
    }
    const { moveId, ...ends } = move
    const identity = {
      ...ends,
      sessionId: 'chat-one',
      targetSessionId: '11111111-1111-4111-8111-111111111111',
      botMove: moveId
    }
    const database = await openTestAgentSessionDatabase(root)
    const { proof } = await packChat(database, 'chat-one', move.installationId)
    const lock = { action: 'lock' as const, identity, proof, label: 'Mac mini' }
    expect(await chats.moveChat(lock)).toBe('locked')
    store.parts.bots.saveBotOfferRow('botDeparture', bot.id, {
      state: 'locked',
      move: { ...move, botId: bot.id, account: 'ada' }
    })
    const goesOn = vi.fn(async () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ending a lock uses only these
    setStructuredAgentSessionHost({
      serialize: async (_id: string, run: () => Promise<unknown>) => run(),
      hasSession: () => false,
      subscribeTurnCompletions: () => () => {},
      publishConversationName: () => {},
      continueAfterMove: goesOn,
      reads: { sessionAgent: () => 'claude', subscribeBackgroundWork: () => () => {} },
      deps: { store: chats, journalDatabase: database }
    } as unknown as StructuredAgentSessionHost)

    // Nothing starts in its chats, and what it holds would stay behind.
    await vi.waitFor(() => expect(chatPaused(runtime, 'chat-one')).toBe('leaving'))
    // An event stays due, and holds up nobody else's.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only whose it is counts here
    const automation = { id: 'daily', bot: { botId: bot.id } } as unknown as Automation
    vi.spyOn(store, 'listAutomations').mockReturnValue([automation])
    const event = { triggerId: 'mail', source: 'gmail', event: 'new_email', key: '1' } as const
    await expect(
      runtime.parts.commands.automations.runForEvent('daily', { ...event, occurredAt: NOW })
    ).rejects.toBeInstanceOf(DeliverAgainError)
    expect(await records.departures.callOff({ ...move, botId: bot.id })).toBe('here')
    expect(chatPaused(runtime, 'chat-one')).toBe(false)
    // Another owner's bot rests also with bots off.
    const enabled = vi.spyOn(records, 'enabled').mockReturnValue(false)
    const old = { accountId: 'maya', name: 'Maya Lind', orgId: 'org', to: 'lea', moveId }
    const rests = { ...old, named: false, phase: 'rests' as const }
    store.parts.bots.saveBotOfferRow('botOldOwner', bot.id, rests)
    expect(chatPaused(runtime, 'chat-one')).toBe('unavailable')
    store.parts.bots.saveBotOfferRow('botOldOwner', bot.id, undefined)
    enabled.mockRestore()
    expect(chats.getRecord('chat-one')).not.toBeNull()
    expect(chats.chatMove('chat-one')).toBeUndefined()
    expect(goesOn).toHaveBeenCalledWith('chat-one', null, 'here')
    expect(records.departures.leaving().size).toBe(0)

    // Where the bot went, they stay as copies that name their new place, also when a stop cut that.
    expect(await chats.moveChat(lock)).toBe('locked')
    const gone = { state: 'gone' as const, move: { ...move, botId: bot.id, account: 'ada' }, bot }
    store.parts.bots.saveBotOfferRow('botDeparture', bot.id, gone)
    store.removeBot(bot)
    records.departures.resume()
    // It loads its modules first.
    await vi.waitFor(
      () => expect(store.parts.bots.getBotOfferRow('botDeparture', bot.id)?.chatsEnded).toBe(true),
      { timeout: 20_000 }
    )
    expect(chats.chatMove('chat-one')).toMatchObject({ state: 'moved', label: 'Mac mini' })
  } finally {
    setStructuredAgentSessionHost(null)
    await closeTestAgentSessionRecordStores()
    await closeTestStores()
    await rm(root, { recursive: true, force: true })
  }
})
