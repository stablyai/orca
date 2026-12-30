// Runtime metadata for Muse Code over native MSP (`muse serve`).

import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  resumeInvocationAfterMarker,
  resumeInvocationFromOptions,
  titleSearchResumeAsTargetless,
  type StructuredAgentResumeInvocation
} from '../../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { supportsSupervisedProviderChildLocation } from '../../../provider-process/supervised-provider-child-location'
import {
  MUSE_MSP_BASE_ENV,
  MUSE_MSP_MINIMUM_VERSIONS,
  resolveMuseAccountDir,
  resolveMuseMspCommandAsync
} from '../../../muse/msp/msp-launch'
import { activeMuseManagedAccountEnv } from '../../../muse/muse-managed-account-env'
import { MUSE_MSP_AGENT } from '../../../muse/muse-msp-agent-definition'
import { MUSE_TRANSCRIPT_IMPORT } from '../../../muse/muse-transcript-import'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { inheritWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import { lazyModelCatalogProbe } from '../model-catalog/lazy-model-catalog-probe'
import type { StructuredAgentRuntimeMetadata } from './structured-agent-runtime-registration-types'

// `muse resume` accepts a UUID or session name; `muse exec --session-id` resumes headlessly.
export function parseMuseResumeArgs(
  args: readonly string[]
): StructuredAgentResumeInvocation | null {
  if (args[0] === 'exec') {
    return resumeInvocationFromOptions(args.slice(1), {
      targetless: [],
      markers: ['--session-id']
    })
  }
  // Global flags may precede `resume`; any other first word is another command or prose.
  if (args[0] !== 'resume' && !args[0]?.startsWith('-')) {
    return null
  }
  return titleSearchResumeAsTargetless(resumeInvocationAfterMarker(args, ['resume']))
}

export const MUSE_MSP_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: MUSE_MSP_AGENT,
  modelCatalog: (context) => ({
    kind: 'probe',
    listingNamesConfiguredModel: true,
    probe: lazyModelCatalogProbe(
      async () =>
        (await import('../../../muse/msp/msp-model-catalog')).createMuseMspModelCatalogProbe({
          resolveEnvironment: (status) =>
            context.environment.resolveAgentEnvironment('muse', status),
          refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
          ...(context.deps.resolveAgentCommandSettings
            ? { resolveCommandSettings: context.deps.resolveAgentCommandSettings }
            : {})
        }),
      { legacy: false }
    )
  }),
  transcriptImport: MUSE_TRANSCRIPT_IMPORT,
  sessionHistory: {
    rowAgents: ['muse'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: parseMuseResumeArgs
  },
  supportsLocation: supportsSupervisedProviderChildLocation,
  launchCheck: {
    resolveLaunch: async (shellEnv, commandSettings) => {
      const env = { ...shellEnv, ...MUSE_MSP_BASE_ENV }
      const resolved = await resolveMuseMspCommandAsync(env, commandSettings)
      const mergedEnv = resolved.envOverrides
        ? overlayEnvironmentVariables(
            overlayEnvironmentVariables(shellEnv, resolved.envOverrides, process.platform),
            MUSE_MSP_BASE_ENV,
            process.platform
          )
        : env
      if (resolved.envOverrides) {
        inheritWindowsDiscoveryPath(shellEnv, mergedEnv)
      }
      return { ...resolved, env: mergedEnv }
    },
    minimumVersions: MUSE_MSP_MINIMUM_VERSIONS
  },
  chatProgram: {
    resolve: async (shellEnv, commandSettings) => {
      const env = { ...shellEnv, ...MUSE_MSP_BASE_ENV }
      const resolved = await resolveMuseMspCommandAsync(env, commandSettings)
      const mergedEnv = resolved.envOverrides
        ? overlayEnvironmentVariables(
            overlayEnvironmentVariables(shellEnv, resolved.envOverrides, process.platform),
            MUSE_MSP_BASE_ENV,
            process.platform
          )
        : env
      if (resolved.envOverrides) {
        inheritWindowsDiscoveryPath(shellEnv, mergedEnv)
      }
      return { ...resolved, env: mergedEnv }
    }
  },
  resolveAccountHome: async ({ launchEnv }) =>
    agentSessionAccountHome(
      MUSE_MSP_AGENT,
      activeMuseManagedAccountEnv().XDG_DATA_HOME ?? resolveMuseAccountDir(launchEnv)
    )
}
