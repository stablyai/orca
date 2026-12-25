import { join } from 'node:path'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import { resolveStructuredEnvAccountHomePath } from '../runtime/agent-session/environment/structured-agent-account-home'
import type { StructuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../native-chat/agent-launch/structured-agent-command-resolution'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { lazyModelCatalogProbe } from '../runtime/agent-session/model-catalog/lazy-model-catalog-probe'
import { OMP_RPC_AGENT } from './rpc-agent-definition'
import { PI_RPC_FAMILY_OMP } from '../pi/rpc/pi-rpc-family'
import { managedAgentCli } from '../managed-agent-cli/managed-agent-cli-registry'
import { OMP_SESSION_HISTORY } from './omp-session-history'
import { OMP_TRANSCRIPT_IMPORT } from './omp-transcript-import'

function resolveOmpRpcProgramAsync(
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings = {}
): Promise<StructuredAgentCommand> {
  const homePath = env.HOME ?? env.USERPROFILE
  return resolveStructuredAgentCommandAsync('omp', commandSettings, {
    pathEnv: readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null,
    ...(homePath ? { homePath } : {})
  })
}

export const OMP_RPC_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: OMP_RPC_AGENT,
  modelCatalog: (context) => ({
    kind: 'probe',
    // `get_available_models` marks no model as the one OMP runs by default.
    listingNamesConfiguredModel: false,
    probe: lazyModelCatalogProbe(
      async () =>
        (await import('../pi/rpc/options/rpc-model-catalog-probe')).createPiModelCatalogProbe({
          family: PI_RPC_FAMILY_OMP,
          resolveEnvironment: () => context.environment.resolveAgentEnvironment('omp'),
          resolveSavedEnvironment: () => context.environment.resolveAgentEnvironment('omp', true),
          refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
          ...(context.deps.resolveAgentCommandSettings
            ? { resolveCommandSettings: context.deps.resolveAgentCommandSettings }
            : {})
        }),
      { legacy: false }
    )
  }),
  transcriptImport: OMP_TRANSCRIPT_IMPORT,
  sessionHistory: OMP_SESSION_HISTORY,
  supportsLocation: supportsSupervisedProviderChildLocation,
  launchCheck: {
    resolveLaunch: async (env, commandSettings) => ({
      ...(await resolveOmpRpcProgramAsync(env, commandSettings)),
      env
    }),
    minimumVersions: PI_RPC_FAMILY_OMP.minimumVersions
  },
  chatProgram: {
    resolve: async (env, commandSettings) => ({
      ...(await resolveOmpRpcProgramAsync(env, commandSettings)),
      env
    }),
    // Hosts without the user's own install can install Orca's copy.
    installable: () => managedAgentCli('omp').available()
  },
  resolveAccountHome: async ({ launchEnv }) =>
    agentSessionAccountHome(
      OMP_RPC_AGENT,
      resolveStructuredEnvAccountHomePath({
        launchEnv,
        variable: 'PI_CODING_AGENT_DIR',
        defaultPath: (homePath) => join(homePath, '.omp', 'agent')
      })
    )
}
