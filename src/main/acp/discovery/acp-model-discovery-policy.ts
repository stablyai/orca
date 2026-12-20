import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentModelCatalogProgress } from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { runAgentModelCatalogListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { withoutLeadingTerminalEscapes } from '../../../shared/json-stream/terminal-escape-prefix'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpLaunchInvocation } from '../launch/acp-launch-invocation'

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

export async function readAcpCommandModels(options: {
  listing: { args: readonly string[]; parse(stdout: string): AgentSessionModelOption[] }
  resolved: Pick<AcpLaunchInvocation, 'spec' | 'command' | 'prefixArgs' | 'env' | 'envToDelete'>
  runListing?: typeof runAgentModelCatalogListing
  cwd: string
  signal?: AbortSignal
  configInput: AcpModelConfigInput
  optional?: boolean
  models?: readonly AgentSessionModelOption[]
  /** Runs the listing in a disposable folder (and private home) like a chat, then cleans it up. */
  prepare?: () => Promise<{
    args: readonly string[]
    cwd?: string
    cleanup?: () => Promise<void>
  }>
}): Promise<AgentSessionModelOption[]> {
  let prepared: Awaited<ReturnType<NonNullable<typeof options.prepare>>> | undefined
  let stdout: string | undefined
  try {
    prepared = await options.prepare?.()
    stdout = await (options.runListing ?? runAgentModelCatalogListing)(
      {
        command: options.resolved.command,
        args: [...options.resolved.prefixArgs, ...(prepared?.args ?? options.listing.args)],
        cwd: prepared?.cwd ?? options.cwd,
        env: options.resolved.env,
        envToDelete: options.resolved.envToDelete
      },
      {
        site: `${options.resolved.spec.agent}-model-catalog-probe`,
        signal: options.signal,
        timeoutMs: null
      }
    )
  } catch (error: unknown) {
    if (!options.optional || options.signal?.aborted) {
      throw error
    }
  } finally {
    await prepared?.cleanup?.()
  }
  if (stdout === undefined) {
    return [...(options.models ?? [])]
  }
  const listed = await applyLazyCommandConfigModelEfforts(
    options.listing.parse(withoutLeadingTerminalEscapes(stdout)),
    options.resolved.spec.modelConfigEfforts,
    options.configInput
  )
  const models = options.models ?? []
  const seen = new Set(models.map(({ id }) => id))
  return [...models, ...listed.filter(({ id }) => !seen.has(id))]
}

export function acpModelCatalogProbeResult(
  models: AgentSessionModelOption[],
  attemptedModels?: string[],
  configured?: { model?: string; effort?: string }
) {
  return {
    models,
    origin: 'probe' as const,
    ...(models.some((m) => m.supportsFastMode === true) && {
      fastModeSupport: { supported: true as const }
    }),
    ...(attemptedModels ? { attemptedModels } : {}),
    ...(configured ? { configured } : {})
  }
}

export function acpSessionPublishHooks(publish?: AgentModelCatalogProgress) {
  return {
    onProgress: publish
      ? (result: { models: AgentSessionModelOption[]; attemptedModels: string[] }) =>
          publish({ ...result, origin: 'probe', complete: false }, true)
      : undefined,
    deferred:
      publish?.defer && publish.demanded
        ? {
            defer: (
              read: () => { models: AgentSessionModelOption[]; attemptedModels: string[] },
              known: (model: string) => boolean
            ) => publish.defer?.(() => ({ ...read(), origin: 'probe', complete: false }), known),
            demanded: publish.demanded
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

/** Needs session deletion, disposable storage or `discardSession` to leave no history behind. */
export type AcpSessionModelDiscovery = {
  kind: 'session'
  listingNamesConfiguredModel: boolean
  /** Providers that copy account data into a listing own its temporary storage and cleanup. */
  createSessionFolder?(dataDirectory: string): Promise<{ path: string; remove(): Promise<void> }>
  /** The agent's listing arguments when its session storage must live in a disposable folder. */
  argsInSessionFolder?(
    folder: string,
    args: string[],
    env: Readonly<Record<string, string>>,
    options?: { antigravityChatAuth?: AntigravityChatAuthConfig }
  ): string[] | Promise<string[]>
  /** Models the agent's CLI lists beyond its session, such as custom models. */
  commandListing?: {
    args: readonly string[]
    parse(stdout: string): AgentSessionModelOption[]
  }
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
  return (
    acpListingNeedsChatFolder(discovery) ||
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
  return discovery.otherReleasesListInSession
    ? { kind: 'session', listingNamesConfiguredModel: discovery.listingNamesConfiguredModel }
    : null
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
