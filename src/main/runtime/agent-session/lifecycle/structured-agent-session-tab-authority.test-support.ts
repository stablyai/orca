import type { MockInstance } from 'vitest'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  createStore,
  closeTestStores,
  testState
} from '../../../persistence/persistence-test-harness'
import { initOrcaProfilePaths } from '../../../orca-profiles/profile-storage-paths'
import { closeTestJournalHostDatabases } from '../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { openTestAgentSessionRecordStoreSlot } from '../records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../records/agent-session-record-store-persistence.test-fixture'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { OrcaRuntimeService } from '../../orca-runtime'
import { withChatTabChanges } from '../../session-tabs/chat/agent-session-tab-layout'
import { collectSavedStructuredAgentSessionIds } from './saved-structured-agent-session-restoration'
import { chatTabCommandsSettled } from '../../terminal/layout/session-layout-apply.test-fixture'
import { stopStructuredAgentSessionRuntime } from '../installation/structured-agent-session-runtime'
import * as agentCommands from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { closeBotsDbStores } from '../../../bots/db-worker/bots-db-worker-entry'
import { runBotsDbWorkerInProcess } from '../../../bots/work/bot-work-worker.test-fixture'

export const B = 'chat-b-0002',
  C = 'chat-c-0003',
  G = 'chat-gone-0004'
export let root: string
// A restore's launch continuation runs on its own and reads the recovery capsule under a lock file in `root`.
const launchContinuations = new Set<Promise<unknown>>()
async function launchContinuationsSettled(): Promise<void> {
  const pending = [...launchContinuations]
  launchContinuations.clear()
  await Promise.all(pending)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-tab-authority-'))
  testState.dir = root
  // An agent launch marks its folder trusted in the home's agent config.
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  vi.stubEnv('CODEX_HOME', join(root, 'home', '.codex'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(agentCommands, 'resolveStructuredAgentCommandAsync').mockImplementation(async () => ({
    command: join(root, 'agent-not-installed'),
    prefixArgs: []
  }))
  runBotsDbWorkerInProcess()
})
// Every runtime a test opened, a reloaded one's predecessor too: each holds `root`'s orchestration
// database open until its process would exit.
const runtimes = new Set<AuthorityRuntime>()

afterEach(async () => {
  await chatTabCommandsSettled()
  await launchContinuationsSettled()
  await stopStructuredAgentSessionRuntime()
  await closeTestStores()
  await closeTestJournalHostDatabases()
  // A connection left open writes its WAL while `root` is removed (ENOTEMPTY on CI); a late writer is retried below.
  for (const runtime of runtimes) {
    runtime.closeOrchestrationDb()
  }
  runtimes.clear()
  closeBotsDbStores()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

export class AuthorityRuntime extends OrcaRuntimeService {
  constructor(...args: ConstructorParameters<typeof OrcaRuntimeService>) {
    super(...args)
    runtimes.add(this)
    const { chats, recovery, tabs } = this.parts
    const continueAfter = recovery.continueAfterStartupRestoration.bind(recovery)
    recovery.continueAfterStartupRestoration = (restoration) => {
      const continuing = continueAfter(restoration)
      launchContinuations.add(
        continuing.catch(() => {}).then(() => chats.structuredAgentSessionLaunchContinuation.done)
      )
      return continuing
    }
    tabs.refreshMobileSessionPtyRecords = async () => new Set()
  }

  /** As its process exiting would: the orchestration database's connection, and its threads. */
  closeOrchestrationDb(): void {
    const { orchestrationDatabase } = this.parts.orchestration
    orchestrationDatabase.current?.close()
    orchestrationDatabase.current = null
  }

  capturedSelection() {
    return this.parts.host.inputs.legacyStructuredSessionTabIds
  }
  live(id: string) {
    return this.parts.chats['localChatTabs'].isPresented(id)
  }
}

export async function authorityProfile(
  ids: string[] = [B],
  options: {
    visible?: string[]
    records?: string[]
    /** Fields a seeded record has beyond the fixture's (a fork's `forkedFrom`, a saved name). */
    recordFields?: Record<string, Partial<AgentSessionRecord>>
  } = {},
  profile = createStore()
) {
  initOrcaProfilePaths()
  const group = profile.createProjectGroup({
    name: 'Chats',
    parentPath: root,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = profile.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: root,
    name: 'Chat owner'
  })
  const workspace: string = folderWorkspaceKey(folder.id)
  const records = (options.records ?? ids.filter((id) => id !== G)).map((id) => {
    const record = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: id,
        ownerProcess: null,
        reservedSpawnToken: null,
        claimStatus: 'released'
      })
    )
    return {
      ...record,
      ...options.recordFields?.[id],
      location: {
        ...record.location,
        ...options.recordFields?.[id]?.location,
        workspaceId: workspace
      }
    }
  })
  await seedTestAgentSessionRecordStore(root, {
    records,
    ...(options.visible
      ? {
          sessionTabs: options.visible.map((sessionId) => ({
            tabId: structuredAgentSessionTabId(sessionId),
            sessionId
          }))
        }
      : {})
  })
  const saved = withChatTabChanges(
    'local',
    getDefaultWorkspaceSession(),
    workspace,
    ids.map((sessionId) => ({
      open: { sessionId, agent: 'codex', tabId: structuredAgentSessionTabId(sessionId) }
    }))
  )
  if (saved) {
    profile.parts.sessionSnapshots.setWorkspaceSession(saved)
  }
  await profile.flushPendingOrThrowAsync()
  return { profile, workspace, groupId: group.id, folderId: folder.id }
}

type AuthorityProfile = Awaited<ReturnType<typeof authorityProfile>>

export type AuthorityRig = AuthorityProfile & {
  runtime: AuthorityRuntime
  store: AgentSessionRecordStore
  host: StructuredAgentSessionHost
  acquire: MockInstance<StructuredAgentSessionHost['deps']['adapter']['acquire']>
}

export async function openAuthorityRuntime(
  rig: AuthorityProfile,
  runtime = new AuthorityRuntime(rig.profile),
  installFirst = false
): Promise<AuthorityRig> {
  await openTestAgentSessionRecordStoreSlot({
    stateDirectory: root,
    hostId: 'local',
    legacySessionTabIds: runtime.capturedSelection(),
    teammateHomeBots: () => [],
    logger: createStructuredAgentSessionLogger()
  })
  // Exercise the production admission route before the real host installer reuses its slot.
  if (installFirst) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  }
  const store = await runtime.parts.host.openAgentSessionRecordStore()
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('the production host must be installed')
  }
  host.stopDelivery()
  host.deps.onSessionStatusChanged = undefined
  host.deps.conversationNaming = undefined
  host.deps.statusSink = { publish: vi.fn(), forget: vi.fn() }
  const acquire = vi
    .spyOn(host.deps.adapter, 'acquire')
    .mockRejectedValue(new Error('no providers in a visibility contract'))
  return { ...rig, runtime, store, host, acquire }
}

export function savedIds(rig: AuthorityProfile) {
  return collectSavedStructuredAgentSessionIds(rig.profile.getWorkspaceSession('local'))
}
/** `restore: false` leaves the restore to the first call that needs it, as a host's cold start does. */
export async function physicalReload(rig: AuthorityRig, options: { restore?: false } = {}) {
  await chatTabCommandsSettled()
  await launchContinuationsSettled()
  await stopStructuredAgentSessionRuntime()
  rig.profile.flushOrThrow()
  await closeTestStores()
  await closeTestJournalHostDatabases()
  const profile = createStore()
  const fresh = await openAuthorityRuntime({ ...rig, profile }, new AuthorityRuntime(profile))
  if (options.restore !== false) {
    await fresh.runtime.parts.chats.restoreStructuredAgentSessionTabs()
  }
  await chatTabCommandsSettled()
  return fresh
}
