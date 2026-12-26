import { homedir } from 'node:os'
import { join } from 'node:path'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { expandLeadingHomePath, resolveHomeDirOverride } from '../filesystem/home-path-expansion'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import type { StructuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../native-chat/agent-launch/structured-agent-command-resolution'
import { PI_RPC_AGENT } from './rpc-agent-definition'
import { managedAgentCli } from '../managed-agent-cli/managed-agent-cli-registry'
import { PI_RPC_MINIMUM_VERSIONS } from './rpc/launch/rpc-launch-resolution'
import { resolveDiscoveryWindowsPiShimAsync } from './rpc/launch/rpc-windows-shim-resolution'
import { lazyModelCatalogProbe } from '../runtime/agent-session/model-catalog/lazy-model-catalog-probe'
import { PI_SESSION_HISTORY } from './transcripts/pi-session-history'
import { PI_TRANSCRIPT_IMPORT } from './transcripts/pi-transcript-import'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'

function resolvePiRpcProgramAsync(
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings = {}
): Promise<StructuredAgentCommand> {
  const homePath = env.HOME ?? env.USERPROFILE
  return resolveStructuredAgentCommandAsync('pi', commandSettings, {
    pathEnv: readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null,
    ...(homePath ? { homePath } : {})
  })
}

export const PI_RPC_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: PI_RPC_AGENT,
  modelCatalog: (context) => ({
    kind: 'probe',
    // `get_available_models` marks no model as the one Pi runs by default.
    listingNamesConfiguredModel: false,
    probe: lazyModelCatalogProbe(
      async () =>
        (await import('./rpc/options/rpc-model-catalog-probe')).createPiModelCatalogProbe({
          resolveEnvironment: () => context.environment.resolveAgentEnvironment('pi'),
          resolveSavedEnvironment: () => context.environment.resolveAgentEnvironment('pi', true),
          refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
          ...(context.deps.resolveAgentCommandSettings
            ? { resolveCommandSettings: context.deps.resolveAgentCommandSettings }
            : {})
        }),
      { legacy: false }
    )
  }),
  transcriptImport: PI_TRANSCRIPT_IMPORT,
  sessionHistory: PI_SESSION_HISTORY,
  supportsLocation: supportsSupervisedProviderChildLocation,
  launchCheck: {
    resolveLaunch: async (env, commandSettings) => {
      const resolved = await resolvePiRpcProgramAsync(env, commandSettings)
      return {
        ...(await resolveDiscoveryWindowsPiShimAsync(resolved, env, commandSettings)),
        env
      }
    },
    minimumVersions: PI_RPC_MINIMUM_VERSIONS
  },
  chatProgram: {
    resolve: async (env, commandSettings) => ({
      ...(await resolvePiRpcProgramAsync(env, commandSettings)),
      env
    }),
    installable: () => managedAgentCli('pi').available()
  },
  resolveAccountHome: async ({ launchEnv }) => {
    const tildeHome = resolveAbsoluteDirOverride(
      readEnvironmentVariable(launchEnv, process.platform === 'win32' ? 'USERPROFILE' : 'HOME'),
      homedir()
    )
    const saved = readEnvironmentVariable(launchEnv, 'PI_CODING_AGENT_DIR')?.trim()
    const path =
      saved === undefined
        ? resolveHomeDirOverride(process.env.PI_CODING_AGENT_DIR, tildeHome)
        : expandLeadingHomePath(saved, tildeHome)
    return agentSessionAccountHome(PI_RPC_AGENT, path || join(homedir(), '.pi', 'agent'))
  }
}
