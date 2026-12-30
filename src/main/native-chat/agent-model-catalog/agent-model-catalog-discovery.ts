import type { StructuredAgentResolutionOperation } from '../agent-launch/structured-agent-command-resolution'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogSuccess } from './agent-model-catalog-entry'

export type AgentModelCatalogProgress = ((
  success: AgentModelCatalogSuccess,
  accountKnown?: boolean
) => void) & {
  /** Retain the latest accumulator; only real reads or settlement materialize it. */
  defer?: (read: () => AgentModelCatalogSuccess, known: (model: string) => boolean) => void
  demanded?: () => ReadonlySet<string>
  /** A provisional list can reuse effort menus for the same launch inputs. */
  priorOnFallback?: () => AgentModelCatalogSuccess['models'] | undefined
  /** Update the flight's observed input stamp right after probe-time home preparation. */
  observePreparedStamp?: (stamp: string) => void
}

/** Process-only listings can verify inventory, but cannot disprove a profile's default. */
export type CatalogEnvironmentStatus = { cachedOnly: boolean; stampPrefix: string }
export const PROCESS_CATALOG_STAMP = 'process:'

/** A process fallback is not evidence that the user's launch environment changed. */
export class PendingCatalogEnvironment extends Error {
  constructor(readonly firstRun?: Promise<void>) {
    super('The launch profile is unavailable for comparison')
  }
}

export type AgentModelCatalogResolvedProbe = {
  identity: unknown
  inputStamp?: string
  /** The other listing scope with the same command and settings. */
  alternateInputStamp?: string
  /** The only folder whose chats get this stamp; absent when every folder shares it. */
  stampFolder?: string
  /** Names no folder or the home folder, so a running folder listing under the alternate stamp also answers it. */
  joinsFolderListing?: true
  /** Adds the models this program can run but doesn't list; never saved. */
  withPublished?: (listed: AgentModelCatalogSuccess['models']) => AgentModelCatalogSuccess['models']
  /** `operation` owns the run; it defaults to the one the invocation was resolved under. */
  run: (
    signal?: AbortSignal,
    operation?: StructuredAgentResolutionOperation,
    selectedModels?: readonly string[],
    publish?: AgentModelCatalogProgress
  ) => Promise<AgentModelCatalogSuccess>
}

export type AgentModelCatalogStampScope = Pick<
  AgentModelCatalogResolvedProbe,
  'alternateInputStamp' | 'stampFolder' | 'joinsFolderListing'
>

/** Recover reruns shell lookup after a miss; snapshot and saved never do. */
export type AgentModelCatalogLookup = 'saved' | 'snapshot' | 'recover'

export type AgentModelCatalogProbe = ((
  accountHome: AgentSessionAccountHome,
  options?: {
    signal?: AbortSignal
    workspacePath?: string
    cwd?: string
    selectedModels?: readonly string[]
    operation?: StructuredAgentResolutionOperation
    publish?: AgentModelCatalogProgress
  }
) => Promise<AgentModelCatalogSuccess>) & {
  resolveLegacy?: (
    home: AgentSessionAccountHome,
    operation?: StructuredAgentResolutionOperation,
    lookup?: AgentModelCatalogLookup
  ) => Promise<AgentModelCatalogResolvedProbe>
  resolve?: (
    home: AgentSessionAccountHome,
    cwd: string,
    lookup?: AgentModelCatalogLookup,
    operation?: StructuredAgentResolutionOperation,
    /** Where a chat would launch, for resolving the executable; the listing still runs in `cwd`. */
    launchDirectory?: string
  ) => Promise<AgentModelCatalogResolvedProbe>
}

/** Agents supply probes or opt out; the service owns caching, refresh and publication. */
export type AgentModelCatalogDiscovery =
  | {
      kind: 'probe'
      probe: AgentModelCatalogProbe
      /** True only when listing defaults match the account's actual configured model. */
      listingNamesConfiguredModel: boolean
      /** Project-dependent catalogs require a chat folder and cannot be prewarmed. */
      listsInChatFolder?: true
      /** Too heavy to start speculatively; lists only when asked. */
      listsOnDemand?: true
    }
  | { kind: 'unavailable'; reason: string }
