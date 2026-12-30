import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  hasReplayAccountIdentity,
  replayLaunchDirectoryMatches
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-replay-identity'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { applyStructuredChatWorkspaceTrust } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { ACP_LAUNCH_SPECS } from '../../../agent-acp/acp-launch-registry'
import { customAcpLaunchSpecs } from '../../../acp/launch/custom-acp-launch-registry'
import type { AcpLaunchSpec } from '../../../acp/launch/acp-launch-contract'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import {
  acpHostProgramTakesNewChats,
  resolveAcpLaunchCommand,
  selectAcpHostAccountHome,
  selectAcpHostAccountHomeForCatalog
} from '../../../acp/launch/acp-launch-command'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CLAUDE_CLI_CONVERSATIONS } from '../../../claude/claude-cli-conversations'
import { CODEX_CLI_CONVERSATIONS } from '../../../codex/history/journal-views/codex-cli-conversations'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import { followsDesktopClaudeSelection } from '../../../claude/structured/launch/claude-launch-account'
import { supportsClaudeStructuredLocation } from '../../../claude/structured/launch/claude-structured-location-support'
import { supportsAcpStructuredLocation } from '../../../acp/session/acp-structured-location-support'
import { PI_RPC_RUNTIME_METADATA } from '../../../pi/rpc-runtime-metadata'
import { MUSE_MSP_RUNTIME_METADATA } from './muse-msp-runtime-metadata'
import { ZCODE_RUNTIME_METADATA } from './zcode-runtime-metadata'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  resolveStructuredClaudeAccountHomePath,
  resolveStructuredCodexAccountHomePath
} from '../environment/structured-agent-account-home'
import {
  acpModelCatalogDiscovery,
  claudeModelCatalogDiscovery,
  codexModelCatalogDiscovery
} from '../model-catalog/structured-agent-model-catalog-discovery'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  isManagedAgentCli,
  managedAgentCli
} from '../../../managed-agent-cli/managed-agent-cli-registry'
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath
} from '../../../pty/environment/windows-app-path'
import type {
  StructuredAgentAccountHomeRequest,
  StructuredAgentChatProgram,
  StructuredAgentAccountHomeServices,
  StructuredAgentRuntimeMetadata
} from './structured-agent-runtime-registration-types'

export type StructuredAgentRuntimeCatalogEntry =
  | { kind: 'pi' | 'muse' | 'codex' | 'claude' | 'zcode'; metadata: StructuredAgentRuntimeMetadata }
  | { kind: 'acp'; metadata: StructuredAgentRuntimeMetadata; spec: AcpLaunchSpec }

function mergeResolvedCommandEnv(
  base: Record<string, string>,
  envOverrides: Readonly<Record<string, string>> | undefined,
  specEnv?: Readonly<Record<string, string>>
): Record<string, string> {
  if (!envOverrides) {
    return specEnv ? { ...base, ...specEnv } : base
  }
  const withOverrides = overlayEnvironmentVariables(base, envOverrides, process.platform)
  const merged = specEnv
    ? overlayEnvironmentVariables(withOverrides, specEnv, process.platform)
    : withOverrides
  inheritWindowsDiscoveryPath(base, merged)
  return merged
}

// Why the host's data folder: a start runs Orca's installed release before PATH.
function acpChatProgram(spec: AcpLaunchSpec): StructuredAgentChatProgram {
  const { agent, managedRuntime } = spec
  return {
    resolve: async (shellEnv, commandSettings) => {
      const env = { ...shellEnv, ...spec.env }
      inheritWindowsDiscoveryPath(shellEnv, env)
      const options = { commandSettings, dataDirectory: getProfileUserDataPath() }
      const resolved = await resolveAcpLaunchCommand(spec, env, options)
      return {
        ...resolved,
        env: resolved.envOverrides
          ? mergeResolvedCommandEnv(shellEnv, resolved.envOverrides, spec.env)
          : env
      }
    },
    ...(managedRuntime ? { installable: () => managedRuntime.pin() !== null } : {}),
    // Hosts without the user's own install can install Orca's copy.
    ...(isManagedAgentCli(agent) ? { installable: () => managedAgentCli(agent).available() } : {}),
    ...(spec.hostBackend
      ? {
          hostAlternative: (shellEnv, settings) =>
            acpHostProgramTakesNewChats(spec, shellEnv, getProfileUserDataPath(), settings),
          ...(managedRuntime ? { onlyHostAlternative: () => managedRuntime.pin() === null } : {})
        }
      : {})
  }
}

function cliChatProgram(agent: 'claude' | 'codex'): StructuredAgentChatProgram {
  return {
    resolve: async (env, commandSettings) => {
      const homePath = env.HOME ?? env.USERPROFILE
      const pathEnv = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null
      const options = { pathEnv, ...(homePath ? { homePath } : {}) }
      const resolved = await resolveStructuredAgentCommandAsync(agent, commandSettings, options)
      return { ...resolved, env: mergeResolvedCommandEnv(env, resolved.envOverrides) }
    },
    // Hosts without the user's own install can install Orca's copy.
    installable: () => managedAgentCli(agent).available()
  }
}

export function acpMetadata(spec: AcpLaunchSpec): StructuredAgentRuntimeMetadata {
  const { minimumVersions, sharedToolProcess } = spec
  return {
    ...(spec.hostBackend?.followsSelectionBeforeFirstTurn
      ? { followsSelectionBeforeFirstTurn: true as const }
      : {}),
    definition: acpStructuredAgentDefinition(spec),
    chatProgram: acpChatProgram(spec),
    ...(sharedToolProcess
      ? {
          chatToolIdentityGap: async (accountHome, agentVersion) =>
            sharedToolProcess.sessionEnvGap({
              env: spec.account.environment(accountHome, {}),
              ...(agentVersion ? { agentVersion } : {})
            })
        }
      : {}),
    supportsLocation: (location) => supportsAcpStructuredLocation(spec, location),
    ...(minimumVersions
      ? {
          launchCheck: {
            resolveLaunch: async (shellEnv, commandSettings) => {
              const env = { ...shellEnv, ...spec.env }
              inheritWindowsDiscoveryPath(shellEnv, env)
              const invocation = await resolveAcpLaunchCommand(spec, env, {
                commandSettings,
                dataDirectory: null
              })
              return {
                ...invocation,
                env: invocation.envOverrides
                  ? mergeResolvedCommandEnv(shellEnv, invocation.envOverrides, spec.env)
                  : env
              }
            },
            minimumVersions,
            ...(spec.versionArgs ? { versionArgs: spec.versionArgs } : {})
          }
        }
      : {}),
    // New chats and their model catalog prefer a compatible host program, which a chat's account
    // home then pins; reads such as Orca's own sign-in keep the agent's account.
    resolveAccountHome: async (
      { launchEnv, purpose, permissionMode },
      { stateDirectory, hostLaunchEnvironment, hostSettings, launchArgs }
    ) => {
      const hostModes: Partial<Record<string, string>> | undefined =
        spec.hostBackend?.spec.permissionModeConfig?.values
      // A host program without the chat's permission mode never takes it; `own` sets none.
      const host =
        spec.hostBackend &&
        (purpose === 'launch' || purpose === 'catalog') &&
        (permissionMode === undefined ||
          permissionMode === 'own' ||
          hostModes?.[permissionMode] !== undefined)
          ? await hostLaunchEnvironment(spec.agent)
              .then((env) =>
                purpose === 'catalog'
                  ? selectAcpHostAccountHomeForCatalog(spec, env, stateDirectory, hostSettings())
                  : // A chat starting is someone using the agent, so its program may be asked.
                    selectAcpHostAccountHome(spec, env, stateDirectory, hostSettings(), {
                      startsProgram: true
                    })
              )
              .catch(() => null)
          : null
      return (
        host ??
        spec.account.resolve({
          launchEnv,
          stateDirectory,
          launchArgs: () => launchArgs(spec.agent)
        })
      )
    },
    modelCatalog: (context) => acpModelCatalogDiscovery(spec, context),
    transcriptImport: spec.transcriptImport,
    sessionHistory: spec.sessionHistory
  }
}

async function resolveCodexAccountHomePath(
  request: StructuredAgentAccountHomeRequest,
  services: StructuredAgentAccountHomeServices
): Promise<string> {
  const { launchEnv, purpose, workspacePath, location } = request
  const codexHome = await resolveStructuredCodexAccountHomePath({
    launchEnv,
    resolveLaunchHome:
      purpose === 'launch' ? services.prepareCodexLaunchHome : services.readCodexLaunchHome
  })
  if (purpose === 'launch' && workspacePath && hasReplayAccountIdentity(request.accountFence)) {
    if (!(await replayLaunchDirectoryMatches(request.accountFence!, await workspacePath()))) {
      throw launchAccountFencedError()
    }
  } else if (purpose === 'launch' && workspacePath) {
    await applyStructuredChatWorkspaceTrust('codex', {
      workspacePath: await workspacePath(),
      launchEnv,
      wslDistro: null,
      codexHome,
      settings: services.workspaceTrustSettings(),
      repoDecision: services.workspaceTrustRepoDecision(location)
    })
  }
  return codexHome
}

// One roster supplies both metadata readers and the host's synchronous adapter factories.
export const STRUCTURED_AGENT_RUNTIME_CATALOG: readonly StructuredAgentRuntimeCatalogEntry[] = [
  { kind: 'pi', metadata: PI_RPC_RUNTIME_METADATA },
  { kind: 'muse', metadata: MUSE_MSP_RUNTIME_METADATA },
  { kind: 'zcode', metadata: ZCODE_RUNTIME_METADATA },
  {
    kind: 'codex',
    metadata: {
      definition: CODEX_STRUCTURED_AGENT,
      chatProgram: cliChatProgram('codex'),
      modelCatalog: codexModelCatalogDiscovery,
      ...CODEX_CLI_CONVERSATIONS,
      supportsLocation: (location) => supportsCodexStructuredLocation(location),
      launchFollowsSelection: () => true,
      resolveAccountHome: async (request, services) =>
        agentSessionAccountHome(
          CODEX_STRUCTURED_AGENT,
          await resolveCodexAccountHomePath(request, services)
        )
    }
  },
  {
    kind: 'claude',
    metadata: {
      definition: CLAUDE_STRUCTURED_AGENT,
      chatProgram: cliChatProgram('claude'),
      modelCatalog: claudeModelCatalogDiscovery,
      ...CLAUDE_CLI_CONVERSATIONS,
      supportsLocation: supportsClaudeStructuredLocation,
      // With neither, a launch keeps the record's home (prepareClaudeLaunchAccount).
      launchFollowsSelection: (launchEnv) =>
        getClaudeProfileRouter() !== undefined || followsDesktopClaudeSelection(launchEnv),
      resolveAccountHome: async ({ launchEnv, location, purpose }, services) =>
        agentSessionAccountHome(
          CLAUDE_STRUCTURED_AGENT,
          await resolveStructuredClaudeAccountHomePath({
            launchEnv,
            wslDistro: location?.wslDistro ?? null,
            ...(purpose === 'launch' || purpose === 'identity' ? { purpose: 'identity' } : {}),
            getClaudeConfigDirectory: services.getClaudeConfigDirectory
          })
        )
    }
  },
  ...ACP_LAUNCH_SPECS.map((spec): StructuredAgentRuntimeCatalogEntry => ({
    kind: 'acp',
    metadata: acpMetadata(spec),
    spec
  }))
]

export const STRUCTURED_AGENT_RUNTIME_METADATA: readonly StructuredAgentRuntimeMetadata[] =
  STRUCTURED_AGENT_RUNTIME_CATALOG.map(({ metadata }) => metadata)

const customMetadataCache = new WeakMap<AcpLaunchSpec, StructuredAgentRuntimeMetadata>()

function cachedCustomAcpMetadata(spec: AcpLaunchSpec): StructuredAgentRuntimeMetadata {
  let metadata = customMetadataCache.get(spec)
  if (!metadata) {
    metadata = acpMetadata(spec)
    customMetadataCache.set(spec, metadata)
  }
  return metadata
}

/** Built-in structured agents followed by currently configured custom ACP agents. */
export function structuredAgentRuntimeMetadataList(): readonly StructuredAgentRuntimeMetadata[] {
  const custom = customAcpLaunchSpecs()
  return custom.length === 0
    ? STRUCTURED_AGENT_RUNTIME_METADATA
    : [...STRUCTURED_AGENT_RUNTIME_METADATA, ...custom.map(cachedCustomAcpMetadata)]
}

/** The metadata of `agent`, without constructing its adapter or installing the host. */
export function structuredAgentRuntimeMetadata(
  agent: string
): StructuredAgentRuntimeMetadata | null {
  return (
    structuredAgentRuntimeMetadataList().find(({ definition }) => definition.agent === agent) ??
    null
  )
}

/** The seed options `agent` still registers: a key it stopped offering would refuse the create. */
export function supportedStructuredSeedOptions(
  agent: string,
  options: Readonly<Record<string, string>> | undefined
): Record<string, string> {
  const definition = structuredAgentRuntimeMetadata(agent)?.definition
  return Object.fromEntries(
    Object.entries(options ?? {}).filter(([key]) => definition?.restingOptions.acceptsKey(key))
  )
}

/** Use the registered definition to pin account home; reads/create must not install the host just to inspect it. */
export function requireRegisteredStructuredAgent(agent: StructuredAgentId) {
  const definition = structuredAgentRuntimeMetadata(agent)?.definition
  if (!definition) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'hostUnsupported'
    })
  }
  return definition
}
