// A real chat store and orchestration database behind the production chat-end seams: tab hides, delete
// and the deleted-workspace sweep.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { setStructuredAgentSessionTabVisibility } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host-tabs'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { AgentSessionTabVisibilityOptions } from '../../../agent-session/records/agent-session-tab-table'
import { AgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store'
import type { TeammateHomeBots } from '../../../agent-session/records/agent-session-record-home-names'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore,
  seedTestAgentSessionStoreFromNewerBuild
} from '../../../agent-session/records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import {
  settleChatsOnCommit,
  settleClosingChats,
  type ChatEnd,
  type ChatWorkDeps
} from './ended-chat'

export type HideRig = {
  dir: string
  db: OrchestrationDb
  /** The hook's database lookup, `db` unless a test replaces it. */
  openDb: () => OrchestrationDb | null
  store: AgentSessionRecordStore
  deps: ChatWorkDeps
  host: StructuredAgentSessionHost
  /** The single hide every close and system close runs. */
  hide: (sessionId: string, options?: AgentSessionTabVisibilityOptions) => Promise<void>
  reopen: () => Promise<void>
  close: () => Promise<void>
}

export async function openHideRig(seed: {
  records: AgentSessionRecord[]
  sessionTabs: { tabId: string; sessionId: string }[]
  bots?: ChatWorkDeps['bots']
  teammateHomeBots?: TeammateHomeBots
  /** Saved by a newer Orca, so this one opens it read-only. */
  readOnly?: boolean
}): Promise<HideRig> {
  const dir = await mkdtemp(join(tmpdir(), 'ended-chat-hide-'))
  await seedTestAgentSessionRecordStore(dir, seed)
  if (seed.readOnly) {
    await seedTestAgentSessionStoreFromNewerBuild(dir)
  }
  const db = new OrchestrationDb(':memory:')
  const deps: ChatWorkDeps = {
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: () => {},
    bots: seed.bots ?? (() => [])
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: install() sets the store and host, and the methods are assigned below before the rig is returned.
  const rig = { dir, db, deps, openDb: () => db } as HideRig
  const install = async () => {
    rig.store = seed.readOnly
      ? await openReadOnlyStore(dir)
      : await openTestAgentSessionRecordStore(dir, { teammateHomeBots: seed.teammateHomeBots })
    if (!rig.store.readOnly) {
      await rig.store.backfillBackgroundSessions(() => false)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host reads the hide seams and settlement use, over the real store.
    rig.host = {
      deps: {
        store: rig.store,
        logger: { warn: () => {}, error: () => {} },
        // As the runtime's onStructuredChatsEnding.
        onChatsEnding: (ids: readonly string[], end: ChatEnd) =>
          end === 'closed'
            ? settleClosingChats(() => rig.openDb(), 'epoch', ids, deps)
            : settleChatsOnCommit(() => rig.openDb(), 'epoch', ids, end, deps)
      },
      restartResume: { dismiss: async () => 0 },
      getSessionTabId: (id: string) => rig.store.getSessionTabId(id),
      finishHiddenSessionTabs: () => {},
      hasSession: () => false,
      isSessionTabVisible: (id: string) => rig.store.isSessionTabVisible(id),
      serialize: (_id: string, work: () => Promise<unknown>) => work(),
      mutations: { removeStatus: () => {} },
      reads: { agentStarting: () => false }
    } as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(rig.host)
  }
  await install()
  rig.hide = (sessionId, options) =>
    setStructuredAgentSessionTabVisibility(rig.host, sessionId, false, undefined, options)
  rig.reopen = install
  rig.close = async () => {
    setStructuredAgentSessionHost(null)
    db.close()
    await closeTestAgentSessionDatabase(dir)
    await rm(dir, { recursive: true, force: true })
  }
  return rig
}

// A newer Orca's journal, whose deleted-chat list this build can't read.
async function openReadOnlyStore(dir: string): Promise<AgentSessionRecordStore> {
  const journalDatabase = await openTestAgentSessionDatabase(dir)
  return AgentSessionRecordStore.open({
    journalDatabase,
    records: await journalDatabase.loadRecords(),
    hostId: 'local',
    legacySessionTabIds: [],
    deletedChats: [],
    teammateHomeBots: () => []
  })
}

export function createRun(db: OrchestrationDb, coordinator: string) {
  return db.createRun({
    objective: 'test',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers pass Orca session ids.
    coordinatorOrcaSessionId: coordinator as never
  })
}

export function orchestrationRows(db: OrchestrationDb) {
  return ['runs', 'dispatch_contexts', 'tasks', 'worker_presence', 'messages'].map((table) =>
    db.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  )
}
