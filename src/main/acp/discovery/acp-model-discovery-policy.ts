import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'

/** Model discovery never authenticates interactively. */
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
    }
  | {
      kind: 'command'
      args: readonly string[]
      parse(stdout: string): AgentSessionModelOption[]
      listingNamesConfiguredModel: boolean
      /** Unsupported releases use session discovery when enabled, otherwise live-chat catalogs. */
      supportsVersion?(version: string): boolean
      otherReleasesListInSession?: true
    }
  | AcpSessionModelDiscovery
  | { kind: 'unavailable'; reason: string }

/** A listing session must leave no history behind. */
export type AcpSessionModelDiscovery = {
  kind: 'session'
  listingNamesConfiguredModel: boolean
  sessionFolderArgs?(folder: string): string[]
  /** Arguments that keep the listing session in memory on supported releases. */
  ephemeralSession?: {
    args: readonly string[]
    minimumVersion: string
    env?: Readonly<Record<string, string>>
    configuredModel?(
      env: Readonly<Record<string, string>>,
      runAgent: AcpListingSession['runAgent']
    ): Promise<string | undefined>
  }
  /** The process loads project models from its startup directory, before session/new. */
  startsInChatFolder?: true
  /** Models follow the account, not the project, so the session runs in a private folder. */
  inPrivateFolder?: true
  /** Starting the agent is heavy, so it lists only when a picker asks, never in warm-up. */
  listsOnDemand?: true
  /** Removes a listing session, after its process exits, from an agent that can't delete sessions
   *  over ACP. */
  discardSession?(session: AcpListingSession): Promise<void>
  /** A session in the chat's folder still reports the commands that chat gets, so a resting chat
   *  reads them there (current clients ask when a `/` menu opens). */
  listsCommandsInChatFolder?: true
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
    (discovery.kind === 'session' && !discovery.inPrivateFolder) ||
    (discovery.kind === 'command' && discovery.otherReleasesListInSession === true)
  )
}

/** Whether a resting chat's `/` menu can read the agent's commands from a throwaway session in
 *  its folder. */
export function acpListsCommandsAtRest(discovery: AcpModelDiscovery): boolean {
  // A model-only listing can disable the hooks and tools that contribute commands.
  if (discovery.kind === 'session' && discovery.ephemeralSession) {
    return false
  }
  return (
    acpListingNeedsChatFolder(discovery) ||
    (discovery.kind === 'session' && discovery.listsCommandsInChatFolder === true)
  )
}

export type AcpModelListing = Exclude<AcpModelDiscovery, { kind: 'unavailable' }>

/** Whether `acpModelListingForRelease` needs the installed version. */
export function acpListingDependsOnRelease(discovery: AcpModelDiscovery): boolean {
  return (
    (discovery.kind === 'command' && discovery.supportsVersion !== undefined) ||
    (discovery.kind === 'session' && discovery.ephemeralSession !== undefined)
  )
}

/** How the installed release lists; null when only its chats can. */
export function acpModelListingForRelease(
  discovery: AcpModelDiscovery,
  version: string | null
): AcpModelListing | null {
  if (discovery.kind === 'unavailable') {
    return null
  }
  if (discovery.kind === 'session' && discovery.ephemeralSession) {
    const { minimumVersion } = discovery.ephemeralSession
    return version !== null && compareAppVersions(version, minimumVersion) >= 0 ? discovery : null
  }
  if (discovery.kind !== 'command' || !discovery.supportsVersion) {
    return discovery
  }
  if (version !== null && discovery.supportsVersion(version)) {
    return discovery
  }
  return discovery.otherReleasesListInSession
    ? { kind: 'session', listingNamesConfiguredModel: discovery.listingNamesConfiguredModel }
    : null
}
