import { access, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { botsRootFolder } from '../bots/bot-home'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { connectorStateFolder } from '../bots/profile-state-root'
import { googleTriggerStatePath } from '../google/google-trigger-state-path'
import { imessageConnectorOn } from '../imessage/imessage-switch'
import { getActiveOrcaProfileAccount } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  loadBotSubsystems,
  loadedBotSubsystems,
  whenBotSubsystemsLoaded,
  type BotSubsystemsModule
} from '../runtime/construction/bot-subsystems-slot'
import {
  DeferredAutomationService,
  type AutomationServiceHandle
} from './deferred-automation-service'

type ProfileStore = Pick<
  Store,
  | 'getBots'
  | 'listAutomations'
  | 'listAutomationRuns'
  | 'getRepos'
  | 'getFolderWorkspaces'
  | 'getAllWorktreeMeta'
  | 'getAllWorktreeMetaForHost'
>

function signedInToOrcaCloud(): boolean {
  return getActiveOrcaProfileAccount() !== null
}

function hasExternalConversationLinks(store: ProfileStore): boolean {
  const linked = (record: { externalConversations?: unknown }): boolean =>
    Array.isArray(record.externalConversations) && record.externalConversations.length > 0
  const hosts = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    ...store.getRepos().map(getRepoExecutionHostId)
  ])
  for (const hostId of hosts) {
    if (Object.values(readAllWorktreeMetaForHost(store, hostId)).some(linked)) {
      return true
    }
  }
  return store.getFolderWorkspaces().some(linked)
}

// What the scheduler's first tick without a Google rule leaves, so a later rule does not replay the gap.
const PRUNED_GOOGLE_TRIGGER_STATE = JSON.stringify({ accounts: {}, listeners: {} })

async function hasUnprunedGoogleTriggerState(): Promise<boolean> {
  try {
    return (await readFile(googleTriggerStatePath(), 'utf8')).trim() !== PRUNED_GOOGLE_TRIGGER_STATE
  } catch {
    return false
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** Bot and group homes live in the bots folder, and a group room outlives its last bot. */
function hasBotsFolderHome(store: ProfileStore): boolean {
  const botsRoot = normalizeRuntimePathForComparison(botsRootFolder())
  return store
    .getFolderWorkspaces()
    .some(
      (home) =>
        !home.connectionId &&
        normalizeRuntimePathForComparison(dirname(home.folderPath)) === botsRoot
    )
}

/** Anything the bot subsystems would act on at startup; with none, they load on first demand. */
export async function profileUsesBotSubsystems(store: ProfileStore): Promise<boolean> {
  if (
    store.getBots().length > 0 ||
    hasBotsFolderHome(store) ||
    store.listAutomations().length > 0 ||
    store.listAutomationRuns().length > 0 ||
    hasExternalConversationLinks(store) ||
    signedInToOrcaCloud() ||
    imessageConnectorOn()
  ) {
    return true
  }
  const userDataPath = getProfileUserDataPath()
  const onDisk = await Promise.all([
    hasUnprunedGoogleTriggerState(),
    // Telegram and Lark hosts start from saved credentials alone.
    exists(connectorStateFolder('telegram', userDataPath)),
    exists(connectorStateFolder('lark', userDataPath))
  ])
  return onDisk.some(Boolean)
}

/** Before the runtime is built, so a profile that uses them installs them in startup order. */
export async function loadBotSubsystemsForProfile(
  store: ProfileStore,
  always: boolean
): Promise<void> {
  if (always || (await profileUsesBotSubsystems(store))) {
    await loadBotSubsystems()
  }
}

function demandBotSubsystems(): void {
  loadBotSubsystems().catch((error: unknown) => {
    console.warn('[bots] could not load the bot subsystems', error)
  })
}

/** An Orca sign-in brings the connector its conversations. */
export function demandBotSubsystemsIfSignedIn(): void {
  if (!loadedBotSubsystems() && signedInToOrcaCloud()) {
    demandBotSubsystems()
  }
}

/** The first bot or automation loads what a deferred profile left out. */
function loadBotSubsystemsOnDemand(store: ProfileStore, runtime: OrcaRuntimeService): void {
  const stops = [
    runtime.onBotsWritten(demandBotSubsystems),
    runtime.onClientEvent(
      (event) => {
        if (event.type === 'automationsChanged' && store.listAutomations().length > 0) {
          demandBotSubsystems()
        }
      },
      { consumesTerminalSideEffects: false }
    )
  ]
  whenBotSubsystemsLoaded(() => {
    stops.forEach((stop) => stop())
    // The connector found no conversations to poll for while they were deferred.
    runtime.getConnectorCloud()?.helloInputsChanged()
  })
}

/** The scheduler now for a profile that uses the bot subsystems, else made when they load on demand. */
export function desktopAutomationService(
  runtime: OrcaRuntimeService,
  options: Parameters<BotSubsystemsModule['createRuntimeAutomationService']>[0]
): AutomationServiceHandle {
  const loaded = loadedBotSubsystems()
  if (loaded) {
    return loaded.createRuntimeAutomationService(options)
  }
  const deferred = new DeferredAutomationService()
  runtime.deferAutomationService(deferred)
  whenBotSubsystemsLoaded(({ createRuntimeAutomationService }) => {
    if (!deferred.isStopped) {
      deferred.attach(createRuntimeAutomationService(options))
    }
  })
  loadBotSubsystemsOnDemand(options.store, runtime)
  return deferred
}
