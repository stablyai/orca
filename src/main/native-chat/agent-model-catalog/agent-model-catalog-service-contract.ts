import type { AgentModelCatalogReadRecords } from './agent-model-catalog-running-account'
import type { AgentModelCatalogReadOperation } from './agent-model-catalog-operation'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentModelCatalogEntry,
  AgentModelCatalogLiveListing,
  AgentModelCatalogProbe
} from './agent-model-catalog-store'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type {
  AgentModelCatalogWorkspaceDeps,
  AgentModelCatalogRecord
} from './agent-model-catalog-workspace'
export type AgentModelCatalogProjectScope = {
  workspacePath?: string | null
  workspaceId?: string
  projectId?: string
  executionHostId?: string
}

export type AgentModelCatalogProjectEnvironment = {
  projectId?: string
  env: Record<string, string>
}

export type AgentModelCatalogServiceDeps = AgentModelCatalogWorkspaceDeps & {
  liveAccountHome?: (sessionId: string) => AgentSessionAccountHome | undefined
  getConversation: (sessionId: string) => AgentSessionConversationView | undefined
  getRecord: (sessionId: string) => AgentSessionRecord | undefined
  /** Unlaunchable records cannot authorize probing their account with a different host binary. */
  drivesRecord: (record: AgentModelCatalogRecord) => boolean
  /** Share the launch resolver so recordless reads use the account a new chat would pin. */
  resolveAccountHome: (agent: string) => Promise<AgentSessionAccountHome>
  /** Resolves the selected project's env defaults for a listing and its cache identity. */
  resolveProjectEnvironment?: (
    scope: AgentModelCatalogProjectScope
  ) => Promise<AgentModelCatalogProjectEnvironment | null>
  probes?: Readonly<Partial<Record<string, AgentModelCatalogProbe>>>
  /** Agents whose listing never runs in warm-up. */
  listsOnDemand?: ReadonlySet<string>
  listingNamesConfiguredModel?: ReadonlySet<string>
  /** False means project configuration cannot override the account default. */
  agentReadsProjectModelConfig?: (agent: string) => boolean
  hasChatRecords?: (agent: string) => boolean
}

export type AgentModelCatalogSource = (() => boolean) & {
  bind?: (record: AgentSessionRecord) => void
  release?: () => void
}

/** What a refresh resolves, captured when it starts; no reader's session, deadline or callback. */
export type AgentModelCatalogLaunch = {
  agent: string
  records: AgentModelCatalogReadRecords
  workspacePath?: string | null
  workspaceId?: string
  projectId?: string
  executionHostId?: string
  inSessionWorkspace?: true
  legacy?: boolean
  /** Resolves saved scope only and lists nothing (a saved-only read, or a deleted chat's). */
  passive: boolean
  bindingKey: string
  identity: string
}

export type AgentModelCatalogService = {
  captureRead: (params: AgentModelCatalogReadParams) => AgentModelCatalogReadOperation
  snapshot: (params: AgentModelCatalogReadParams) => AgentSessionModelCatalogResult
  demand: (params: AgentModelCatalogReadParams) => Promise<void>
  /** Explicitly resolves saved scope without listing or refreshing the environment. */
  prepareSaved: (params: AgentModelCatalogReadParams) => Promise<AgentSessionModelCatalogResult>
  captureSource: (
    record: Pick<AgentSessionRecord, 'provider' | 'location'>
  ) => AgentModelCatalogSource
  retireContext: (workspaceId?: string) => void
  peek: (sessionId: string, verifiedOnly?: boolean) => AgentModelCatalogEntry | null
  read: (params: AgentModelCatalogReadParams) => Promise<AgentSessionModelCatalogResult>
  /** Starts or joins the refresh a read needs and answers once it checked its inputs; waits at
   *  most AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS, then reports a still-unchecked refresh as listing. */
  demandAndRead: (params: AgentModelCatalogReadParams) => Promise<AgentSessionModelCatalogResult>
  /** Saves a session's listing and newly learned menus so the next chat starts warm. */
  recordLiveListing: (
    sessionId: string,
    listing: AgentModelCatalogLiveListing,
    source?: () => boolean
  ) => void
  /** Lists, in the background, every agent the user has used here (a saved catalog or a chat)
   *  whose catalog for the account a new chat would pin is missing or old, so a picker never meets
   *  a cold catalog. Resolves once those listings settle. */
  prewarm: () => Promise<void>
  stop: () => void | Promise<void>
  /** A chat under this record's account proved its start: a held reason is re-checked sooner. */
  providerStarted: (record: AgentSessionRecord, source?: () => boolean) => void
}

export type AgentModelCatalogReadParams = {
  agent: string
  /** Older readers follow only actual wait expiry, so retain their terminal wait. */
  progress?: boolean
  records?: AgentModelCatalogReadRecords | null
  operation?: AgentModelCatalogReadOperation
  /** Original explicit operation budget, shared with compatibility saved-scope continuation. */
  deadline?: number
  sessionId?: string
  /** Capability observation only; never changes the chat's selected input. */
  selectedModel?: string
  /** Where a new chat would run; null when one was named but is not a local directory. */
  workspacePath?: string | null
  /** Workspace the host resolved from its selector, for project env lookup. */
  workspaceId?: string
  /** Selected project id from the host, when it already resolved one. */
  projectId?: string
  /** Execution host of the selected workspace; keeps cached catalogs per host. */
  executionHostId?: string
  /** Answer for the folder the named session runs in, as its new-chat read did. */
  inSessionWorkspace?: true
  /** With no entry yet, answer from the listing this read starts or joins instead of `unknown`;
   *  with a held reason past its TTL, from the probe re-checking it. */
  waitForListing?: boolean
  /** Answer only from the saved entry and held reason; start, join or re-check no listing. */
  savedOnly?: boolean
  /** A user's Refresh: the catalog this read resolves to lists again first. */
  relist?: true
  verifiedOnly?: boolean
  legacy?: boolean
  /** Old options readers need account-default presentation, never launch or admission proof. */
  legacyOptionsDisplay?: true
}
