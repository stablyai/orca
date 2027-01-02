import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentModelCatalogProgress } from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { InitializeResponse } from '../generated/acp-protocol.generated'

export type AcpModelConfigInput = {
  env: Readonly<Record<string, string>>
  homePath: string
  directory: string
  /** Bytes already read while stamping inputs; absent keys did not exist or exceeded the cap. */
  configFiles?: ReadonlyMap<string, Buffer>
}
export type AcpModelConfigFiles = (input: AcpModelConfigInput) => string[]
export type AcpModelConfigEfforts = (
  input: AcpModelConfigInput
) => Promise<ReadonlyMap<string, AgentSessionOptionChoice[]>>

export function readAcpModelConfigEfforts(
  read: AcpModelConfigEfforts | undefined,
  input: AcpModelConfigInput
): Promise<ReadonlyMap<string, AgentSessionOptionChoice[]> | undefined> {
  return read ? read(input).catch(() => undefined) : Promise.resolve(undefined)
}

/** Reads config-declared efforts only when command-listed rows still lack an effort menu. */
export async function applyLazyCommandConfigModelEfforts(
  listed: readonly AgentSessionModelOption[],
  read: AcpModelConfigEfforts | undefined,
  input: AcpModelConfigInput
): Promise<AgentSessionModelOption[]> {
  if (!read || !listed.some((row) => row.effortsKnown === false || row.efforts.length === 0)) {
    return [...listed]
  }
  return applyConfigModelEfforts(
    listed,
    await readAcpModelConfigEfforts(read, input),
    'unknown-or-empty'
  )
}

export function acpCatalogProbeResult(
  models: AgentSessionModelOption[],
  attemptedModels?: string[],
  configured?: { model?: string; effort?: string },
  coverage?: AcpListingCoverage
) {
  return {
    models,
    origin: 'probe' as const,
    ...coverage,
    ...(models.some((m) => m.supportsFastMode === true) && {
      fastModeSupport: { supported: true as const }
    }),
    ...(attemptedModels ? { attemptedModels } : {}),
    ...(configured ? { configured } : {})
  }
}

export function acpSessionPublishHooks(
  publish?: AgentModelCatalogProgress,
  coverage?: AcpListingCoverage
) {
  const progress = { origin: 'probe', complete: false, ...coverage } as const
  return {
    onProgress: publish
      ? (result: { models: AgentSessionModelOption[]; attemptedModels: string[] }) =>
          publish({ ...result, ...progress }, true)
      : undefined,
    deferred:
      publish?.defer && publish.demanded
        ? {
            defer: (
              read: () => { models: AgentSessionModelOption[]; attemptedModels: string[] },
              known: (model: string) => boolean
            ) => publish.defer?.(() => ({ ...read(), ...progress }), known),
            demanded: publish.demanded,
            priorOnFallback: publish.priorOnFallback
          }
        : undefined
  }
}

/** Fills unobserved (or empty command-listed) model efforts from config without overriding live menus. */
export function applyConfigModelEfforts(
  models: readonly AgentSessionModelOption[],
  configEfforts: ReadonlyMap<string, readonly AgentSessionOptionChoice[]> | undefined,
  mode: 'unknown-only' | 'unknown-or-empty'
): AgentSessionModelOption[] {
  if (!configEfforts?.size) {
    return [...models]
  }
  return models.map((row) => {
    const configured = configEfforts.get(row.id)
    if (!configured || (mode === 'unknown-only' && row.effortsKnown !== false)) {
      return row
    }
    if (
      mode === 'unknown-or-empty' &&
      row.effortsKnown !== false &&
      (row.efforts.length > 0 || configured.length === 0)
    ) {
      return row
    }
    const { effortsKnown: _known, ...rest } = row
    return { ...rest, efforts: configured.map((choice) => ({ ...choice })) }
  })
}

/** Model discovery never authenticates interactively. */
export type AcpCommandModelDiscovery = {
  kind: 'command'
  args: readonly string[]
  usesConfigFiles?: true
  parse(stdout: string, input?: AcpModelConfigInput): AgentSessionModelOption[]
  listingNamesConfiguredModel: boolean
  /** Unsupported releases use session discovery when enabled, otherwise live-chat catalogs. */
  supportsVersion?(version: string): boolean
  /** `true` lists in the chat's folder; the private form lists once per account. */
  otherReleasesListInSession?:
    | true
    | (Pick<AcpSessionModelDiscovery, 'envInSessionFolder' | 'signInMayComeFromProject'> & {
        inPrivateFolder: true
        supportsVersion(version: string): boolean
      })
  createListingFolder?(
    dataDirectory: string,
    input: {
      env: Readonly<Record<string, string>>
      antigravityChatAuth?: AntigravityChatAuthConfig
    }
  ): Promise<{ path: string; remove(): Promise<void> }>
  envInListingFolder?(folder: string): Record<string, string>
}

export type AcpModelDiscovery =
  | {
      kind: 'initialize'
      read(
        initialized: InitializeResponse,
        connection: {
          requestSessionFreeExtension(method: string, params: unknown): Promise<unknown>
        }
      ): Promise<AgentSessionModelOption[]>
      listingNamesConfiguredModel: boolean
      /** The agent answered with built-in rows because it couldn't reach its model server. */
      isOfflineFallback?(initialized: InitializeResponse): boolean
    }
  | AcpCommandModelDiscovery
  | AcpSessionModelDiscovery
  | { kind: 'unavailable'; reason: string }

/** Listing models must leave no session in the user's history. */
export type AcpSessionModelDiscovery = {
  kind: 'session'
  listingNamesConfiguredModel: boolean
  /** The installed CLI can list the account's models without opening a disposable session. */
  sessionFreeModelListing?: AcpCommandModelDiscovery
  /** Opening a session and selecting models leave no history until the first prompt. */
  persistsOnPrompt?: true
  /** Providers that copy account data into a listing own its temporary storage and cleanup. */
  createSessionFolder?(dataDirectory: string): Promise<{ path: string; remove(): Promise<void> }>
  /** The agent's listing arguments when its session storage must live in a disposable folder. */
  argsInSessionFolder?(
    folder: string,
    args: string[],
    env: Readonly<Record<string, string>>,
    options?: { antigravityChatAuth?: AntigravityChatAuthConfig }
  ): string[] | Promise<string[]>
  /** Environment that keeps the agent's session storage in the listing's disposable folder. */
  envInSessionFolder?(folder: string): Record<string, string>
  /** Create the listing session in its disposable folder instead of the chat's folder. */
  inPrivateFolder?: true
  /** Launch in the chat folder. Before publishing, reject changed inputs or return false for a provisional list. */
  prepareChatFolderListing?(directory: string): Promise<{
    launchInSessionFolder: boolean
    confirm(sessionFolder: string): Promise<boolean>
  }>
  /** A refusal in the private folder does not show that the account is signed out. */
  signInMayComeFromProject?: true
  /** Starting the agent is heavy, so it lists only when a picker asks, never in warm-up. */
  listsOnDemand?: true
  /** Removes a listing session, after its process exits, from an agent that can't delete sessions
   *  over ACP. */
  discardSession?(session: AcpListingSession): Promise<void>
  /** A session in the chat's folder still reports the commands that chat gets, so a resting chat
   *  reads them there (current clients ask when a `/` menu opens). */
  listsCommandsInChatFolder?: true
  /** Whether this release answers a new session only after every provider listed its models. */
  waitsForEveryProvider?(version: string): boolean
}

export type AcpListingSession = {
  sessionId: string
  cwd: string
  accountHomePath: string
  /** Runs the agent's own CLI with the listing's binary, account and environment. */
  runAgent(args: readonly string[]): Promise<string>
}

export function acpListingNeedsChatFolder(discovery: AcpModelDiscovery): boolean {
  return (
    acpListingSessionInChatFolder(discovery) ||
    (discovery.kind === 'session' && discovery.prepareChatFolderListing !== undefined)
  )
}

/** Whether a workspace-scoped custom ACP session listing resolves and spawns in the chat folder. */
export function acpListingRunsInWorkspace(
  spec: { custom?: true; modelDiscovery: AcpModelDiscovery },
  workspace: string
): boolean {
  return Boolean(
    spec.custom &&
    spec.modelDiscovery.kind === 'session' &&
    !spec.modelDiscovery.inPrivateFolder &&
    workspace
  )
}

function acpListingSessionInChatFolder(discovery: AcpModelDiscovery): boolean {
  return (
    (discovery.kind === 'session' && !discovery.inPrivateFolder) ||
    (discovery.kind === 'command' && discovery.otherReleasesListInSession === true)
  )
}

/** Whether a resting chat's `/` menu can read the agent's commands from a throwaway session in
 *  its folder. */
export function acpListsCommandsAtRest(discovery: AcpModelDiscovery): boolean {
  return (
    acpListingSessionInChatFolder(discovery) ||
    (discovery.kind === 'session' && discovery.listsCommandsInChatFolder === true)
  )
}

export type AcpModelListing = Exclude<AcpModelDiscovery, { kind: 'unavailable' }>

/** Whether `acpModelListingForRelease` needs the installed version. */
export function acpListingDependsOnRelease(discovery: AcpModelDiscovery): boolean {
  return discovery.kind === 'command' && discovery.supportsVersion !== undefined
}

/** How the installed release lists; null when only its chats can. */
export function acpModelListingForRelease(
  discovery: AcpModelDiscovery,
  version: string | null
): AcpModelListing | null {
  if (discovery.kind === 'unavailable') {
    return null
  }
  if (discovery.kind !== 'command' || !discovery.supportsVersion) {
    return discovery
  }
  if (version !== null && discovery.supportsVersion(version)) {
    return discovery
  }
  const inSession = discovery.otherReleasesListInSession
  const listing = {
    kind: 'session' as const,
    listingNamesConfiguredModel: discovery.listingNamesConfiguredModel
  }
  if (inSession === true) {
    return listing
  }
  if (!inSession || version === null || !inSession.supportsVersion(version)) {
    return null
  }
  return {
    ...listing,
    inPrivateFolder: true,
    envInSessionFolder: inSession.envInSessionFolder,
    signInMayComeFromProject: inSession.signInMayComeFromProject
  }
}

export type AcpListingCoverage = { listsEveryModel?: true; offlineFallback?: true }

export function acpListingCoverage(
  listing: AcpModelListing,
  version: string | null
): AcpListingCoverage {
  return listing.kind === 'session' &&
    version !== null &&
    listing.waitsForEveryProvider?.(version) === true
    ? { listsEveryModel: true }
    : {}
}

export function requireAcpModelListingForRelease(
  agent: string,
  command: string,
  discovery: AcpModelDiscovery,
  release: { status: string; version: string | null }
): AcpModelListing {
  if (release.status === 'tooOld') {
    throw new Error(`${agent} at ${command} does not run structured chats`)
  }
  const listing = acpModelListingForRelease(discovery, release.version)
  if (listing === null) {
    throw new Error(`${agent} at ${command} lists its models only through its chats`)
  }
  return listing
}
