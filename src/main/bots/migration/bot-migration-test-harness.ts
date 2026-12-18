import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import type { BotMoveRpcEndpoint } from '../../../shared/bots/bot-migration-coordinator'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { Store } from '../../persistence/loading-store/store'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_MOVE_METHOD_MAP } from '../../runtime/rpc/methods/bots-move'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { BotController } from '../bot-controller'
import { localBotHomeFilesystem } from '../bot-home'
import { BotLookAroundStore, lookAroundFileIo, lookAroundStoreFile } from '../bot-look-around-store'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import type { BotMigrationDestinationRuntime } from './bot-migration-import'
import type { BotMigrationSourceRuntime } from './bot-migration-export'
import { BotMigrationJournalStore } from './bot-migration-journal-store'
import { makeFolderWorkspaceFixture } from './bot-migration-test-fixtures'

const tempRoots: string[] = []
const workersToDispose: BotsDbWorkerClient[] = []

export async function cleanupSyntheticHosts(): Promise<void> {
  await closeTestAgentSessionRecordStores()
  closeBotsDbStores()
  while (workersToDispose.length > 0) {
    workersToDispose.pop()?.dispose()
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

export type SyntheticMoveEndpoint = BotMoveRpcEndpoint & {
  dismissChecklist: (params: { botId: string }) => Promise<{ bot: Bot }>
  deleteMovedSource: (params: {
    botId: string
    confirmBotName: string
  }) => Promise<{ deleted: boolean }>
}

export type SyntheticHost = {
  rootDir: string
  botsRoot: string
  attachmentRoot: string
  store: Store
  bots: BotController
  itemsDb: BotsDbWorkerClient
  botItemsRemote: ReturnType<BotsDbWorkerClient['items']>
  botWorkRemote: ReturnType<BotsDbWorkerClient['work']>
  lookAround: BotLookAroundStore
  journal: BotMigrationJournalStore
  recordStore: AgentSessionRecordStore
  automations: Automation[]
  automationRuns: AutomationRun[]
  repos: Repo[]
  projects: Project[]
  cancelledRuns: { automationId: string; runId: string }[]
  runtime: OrcaRuntimeService & BotMigrationSourceRuntime & BotMigrationDestinationRuntime
  refreshRecordStore: (store: AgentSessionRecordStore) => void
  endpoint: (
    caller?: RpcCallerIdentity,
    overrides?: { intercept?: (method: string, params: unknown) => Promise<void> | void }
  ) => SyntheticMoveEndpoint
}

class SyntheticMigrationRuntime extends OrcaRuntimeService {
  protected override createBotsDbWorkerClient(): BotsDbWorkerClient {
    return new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  }
}

export async function createSyntheticHost(args: {
  label: string
  installationId: string
  computerName: string
  accountUserId: string | null
  initialBots?: Bot[]
  repos?: Repo[]
  projects?: Project[]
  folders?: FolderWorkspace[]
  worktreeMeta?: ReturnType<Store['getAllWorktreeMeta']>
  automations?: Automation[]
  automationRuns?: AutomationRun[]
}): Promise<SyntheticHost> {
  const rootDir = mkdtempSync(join(tmpdir(), `orca-mig-${args.label}-`))
  tempRoots.push(rootDir)
  const botsRoot = join(rootDir, 'bots')
  const slackIconsRoot = join(rootDir, 'slack-icons')
  const attachmentRoot = agentSessionAttachmentStoreRoot(rootDir)
  mkdirSync(botsRoot, { recursive: true })
  mkdirSync(slackIconsRoot, { recursive: true })
  mkdirSync(attachmentRoot, { recursive: true })

  const folderWorkspaces: FolderWorkspace[] = [...(args.folders ?? [])]
  const repos: Repo[] = [...(args.repos ?? [])]
  const projects: Project[] = [...(args.projects ?? [])]
  const automations: Automation[] = [...(args.automations ?? [])]
  const automationRuns: AutomationRun[] = [...(args.automationRuns ?? [])]
  const worktreeMeta: ReturnType<Store['getAllWorktreeMeta']> = { ...args.worktreeMeta }

  const store = new Store({
    serializedState: JSON.stringify({
      settings: { botsEnabled: true }
    })
  })
  vi.spyOn(store, 'getProfileStorageDirectory').mockReturnValue(rootDir)
  vi.spyOn(store, 'flushPendingOrThrowAsync').mockResolvedValue()
  vi.spyOn(store, 'getRepos').mockImplementation(() => repos)
  vi.spyOn(store, 'getProjects').mockImplementation(() => projects)
  vi.spyOn(store, 'getAllWorktreeMeta').mockImplementation(() => worktreeMeta)
  vi.spyOn(store, 'getFolderWorkspaces').mockImplementation(() => folderWorkspaces)
  vi.spyOn(store, 'createFolderWorkspace').mockImplementation((input) => {
    const ws = makeFolderWorkspaceFixture({
      id: `fw-${Math.random().toString(36).slice(2, 10)}`,
      name: input.name ?? 'Bot workspace',
      folderPath: input.folderPath ?? ''
    })
    folderWorkspaces.push(ws)
    return ws
  })
  vi.spyOn(store, 'updateFolderWorkspace').mockImplementation((id, patch) => {
    const idx = folderWorkspaces.findIndex((f) => f.id === id)
    if (idx !== -1) {
      folderWorkspaces[idx] = { ...folderWorkspaces[idx], ...patch }
    }
    return folderWorkspaces[idx] ?? null
  })
  vi.spyOn(store, 'importMigratedBotAutomations').mockImplementation((nextAutos, nextRuns) => {
    automations.push(...nextAutos)
    automationRuns.push(...nextRuns)
  })
  vi.spyOn(store, 'deleteAutomation').mockImplementation((autoId) => {
    const idx = automations.findIndex((a) => a.id === autoId)
    if (idx !== -1) {
      automations.splice(idx, 1)
    }
    return idx !== -1
  })

  for (const initialBot of args.initialBots ?? []) {
    store.saveBot(initialBot)
  }
  const cancelledRuns: { automationId: string; runId: string }[] = []

  const bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace: async (input) => store.createFolderWorkspace(input),
    deleteFolderWorkspace: async (id) => {
      const idx = folderWorkspaces.findIndex((f) => f.id === id)
      if (idx !== -1) {
        folderWorkspaces.splice(idx, 1)
      }
    },
    deleteBotAutomations: async (botId) => {
      for (let i = automations.length - 1; i >= 0; i--) {
        if (automations[i].bot?.botId === botId) {
          automations.splice(i, 1)
        }
      }
    },
    botsRoot: () => botsRoot,
    slackIconsRoot: () => slackIconsRoot,
    filesystem: localBotHomeFilesystem
  })

  const itemsDb = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  workersToDispose.push(itemsDb)
  const botItemsRemote = itemsDb.items(join(rootDir, 'bot-items.sqlite'))
  const botWorkRemote = itemsDb.work(join(rootDir, 'bot-work.sqlite'))
  const lookAround = new BotLookAroundStore(
    lookAroundFileIo(() => lookAroundStoreFile(rootDir)),
    () => {}
  )
  const journal = new BotMigrationJournalStore(() => rootDir)
  const runtime = new SyntheticMigrationRuntime(store)
  let currentRecordStore = await openTestAgentSessionRecordStore(rootDir, { hostId: 'local' })

  Object.assign(runtime, {
    bots,
    botItems: { store: () => botItemsRemote },
    lookAround,
    migrationStore: store,
    requireStore: () => store,
    overrideAccountUserId: args.accountUserId,
    overrideComputerName: args.computerName,
    overrideBotsRoot: botsRoot,
    attachmentStoreRoot: attachmentRoot,
    listAutomations: () => automations,
    listAutomationRuns: () => automationRuns,
    listRepos: () => repos,
    listProjects: () => projects,
    getRuntimeId: () => args.installationId,
    readStoreInstallationId: async () => args.installationId,
    openedAgentSessionRecordStore: () => currentRecordStore,
    openAgentSessionRecordStore: async () => currentRecordStore,
    botMigration: {
      botMigrationJournal: journal,
      botWorkStore: () => botWorkRemote,
      migrationProfileAccountUserId: async () => args.accountUserId
    },
    cancelAutomationRun: async (automationId: string, runId: string) => {
      cancelledRuns.push({ automationId, runId })
      const run = automationRuns.find((r) => r.automationId === automationId && r.id === runId)
      if (run) {
        run.status = 'completed'
      }
      return run ?? null
    }
  })

  const host: SyntheticHost = {
    rootDir,
    botsRoot,
    attachmentRoot,
    store,
    bots,
    itemsDb,
    botItemsRemote,
    botWorkRemote,
    lookAround,
    journal,
    get recordStore() {
      return currentRecordStore
    },
    set recordStore(next: AgentSessionRecordStore) {
      currentRecordStore = next
    },
    automations,
    automationRuns,
    repos,
    projects,
    cancelledRuns,
    runtime,
    refreshRecordStore: (nextStore) => {
      currentRecordStore = nextStore
    },
    endpoint: (caller = { kind: 'desktop' }, overrides) => {
      const invoke = async <P, R>(
        def: {
          readonly name: string
          readonly params: { parse: (v: unknown) => P }
          readonly handler: (p: P, ctx: RpcContext) => Promise<R>
        },
        raw: P
      ): Promise<R> => {
        if (overrides?.intercept) {
          await overrides.intercept(def.name, raw)
        }
        return def.handler(def.params.parse(raw), {
          runtime,
          caller,
          clientKind: caller.kind === 'paired-device' ? 'runtime' : undefined
        })
      }

      return {
        preflight: (p) => invoke(BOT_MOVE_METHOD_MAP.preflight, p),
        prepare: (p) => invoke(BOT_MOVE_METHOD_MAP.prepare, p),
        snapshot: (p) => invoke(BOT_MOVE_METHOD_MAP.snapshot, p),
        readChunk: (p) => invoke(BOT_MOVE_METHOD_MAP.readChunk, p),
        stage: (p) => invoke(BOT_MOVE_METHOD_MAP.stage, p),
        stageChunk: (p) => invoke(BOT_MOVE_METHOD_MAP.stageChunk, p),
        verify: (p) => invoke(BOT_MOVE_METHOD_MAP.verify, p),
        confirm: (p) => invoke(BOT_MOVE_METHOD_MAP.confirm, p),
        finalize: (p) => invoke(BOT_MOVE_METHOD_MAP.finalize, p),
        activate: (p) => invoke(BOT_MOVE_METHOD_MAP.activate, p),
        abort: (p) => invoke(BOT_MOVE_METHOD_MAP.abort, p),
        state: (p) => invoke(BOT_MOVE_METHOD_MAP.state, p),
        reclaimToken: (p) => invoke(BOT_MOVE_METHOD_MAP.reclaimToken, p),
        dismissChecklist: (p) => invoke(BOT_MOVE_METHOD_MAP.dismissChecklist, p),
        deleteMovedSource: (p) => invoke(BOT_MOVE_METHOD_MAP.deleteMovedSource, p)
      }
    }
  }

  return host
}
