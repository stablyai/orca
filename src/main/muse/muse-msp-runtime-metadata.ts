// Runtime metadata for Muse Code over native MSP (`muse serve`).

import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  resumeInvocationFromOptions,
  titleSearchResumeAsTargetless,
  type StructuredAgentResumeInvocation
} from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import type { StructuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { lazyModelCatalogProbe } from '../runtime/agent-session/model-catalog/lazy-model-catalog-probe'
import {
  MUSE_MSP_BASE_ENV,
  MUSE_MSP_MINIMUM_VERSIONS,
  resolveMuseAccountDir,
  resolveMuseMspCommandAsync
} from './msp/msp-launch'
import { MUSE_MSP_AGENT } from './muse-msp-agent-definition'

// `muse resume` accepts a UUID or session name; `muse exec --session-id` resumes headlessly.
export function parseMuseResumeArgs(
  args: readonly string[]
): StructuredAgentResumeInvocation | null {
  if (args[0] === 'resume') {
    const candidate = args[1] && !args[1].startsWith('-') ? args[1] : null
    return titleSearchResumeAsTargetless({ target: candidate })
  }
  if (args[0] === 'exec') {
    return resumeInvocationFromOptions(args.slice(1), {
      targetless: [],
      markers: ['--session-id']
    })
  }
  return null
}

export const MUSE_MSP_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: MUSE_MSP_AGENT,
  modelCatalog: (context) => ({
    kind: 'probe',
    listingNamesConfiguredModel: true,
    probe: lazyModelCatalogProbe(
      async () =>
        (await import('./msp/msp-model-catalog')).createMuseMspModelCatalogProbe({
          resolveEnvironment: () => context.environment.resolveAgentEnvironment('muse'),
          resolveSavedEnvironment: () => context.environment.resolveAgentEnvironment('muse', true),
          refreshEnvironmentAfterMiss: context.environment.refreshAfterMissingProgram,
          ...(context.deps.resolveAgentCommandSettings
            ? { resolveCommandSettings: context.deps.resolveAgentCommandSettings }
            : {})
        }),
      { legacy: false }
    )
  }),
  transcriptImport: null,
  sessionHistory: {
    rowAgents: ['muse'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: parseMuseResumeArgs
  },
  supportsLocation: supportsSupervisedProviderChildLocation,
  launchCheck: {
    resolveLaunch: async (shellEnv, commandSettings) => {
      const env = { ...shellEnv, ...MUSE_MSP_BASE_ENV }
      return { ...(await resolveMuseMspCommandAsync(env, commandSettings)), env }
    },
    minimumVersions: MUSE_MSP_MINIMUM_VERSIONS
  },
  chatProgram: {
    resolve: async (shellEnv, commandSettings) => {
      const env = { ...shellEnv, ...MUSE_MSP_BASE_ENV }
      return { ...(await resolveMuseMspCommandAsync(env, commandSettings)), env }
    }
  },
  resolveAccountHome: async ({ launchEnv }) =>
    agentSessionAccountHome(MUSE_MSP_AGENT, resolveMuseAccountDir(launchEnv))
}
