import { homedir } from 'node:os'
import { join } from 'node:path'
import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { expandLeadingHomePath, resolveHomeDirOverride } from '../../filesystem/home-path-expansion'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import { lazyModelCatalogProbe } from '../../runtime/agent-session/model-catalog/lazy-model-catalog-probe'
import type { StructuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { ZCODE_STRUCTURED_AGENT } from './launch/zcode-structured-agent-definition'
import { resolveZcodeRuntime } from './launch/zcode-runtime-resolution'
import { ZCODE_SESSION_HISTORY } from './zcode-session-history'
import { ZCODE_TRANSCRIPT_IMPORT } from './zcode-transcript-import'

export const ZCODE_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: ZCODE_STRUCTURED_AGENT,
  modelCatalog: (context) => ({
    kind: 'probe',
    listingNamesConfiguredModel: true,
    probe: lazyModelCatalogProbe(
      async () =>
        (await import('./catalog/zcode-model-catalog-probe')).createZcodeModelCatalogProbe({
          resolveEnvironment: () => context.environment.resolveAgentEnvironment('zcode'),
          ...(context.deps.resolveAgentCommandSettings
            ? { resolveCommandSettings: context.deps.resolveAgentCommandSettings }
            : {})
        }),
      { legacy: false }
    )
  }),
  transcriptImport: ZCODE_TRANSCRIPT_IMPORT,
  sessionHistory: ZCODE_SESSION_HISTORY,
  supportsLocation: supportsSupervisedProviderChildLocation,
  chatProgram: {
    resolve: async (env, commandSettings) => {
      const runtime = await resolveZcodeRuntime(env, commandSettings)
      return {
        command: runtime.command,
        prefixArgs: runtime.prefixArgs,
        env: { ...env, ...runtime.extraEnv }
      }
    }
  },
  resolveAccountHome: async ({ launchEnv }) => {
    const tildeHome = resolveAbsoluteDirOverride(
      readEnvironmentVariable(launchEnv, process.platform === 'win32' ? 'USERPROFILE' : 'HOME'),
      homedir()
    )
    const saved = readEnvironmentVariable(launchEnv, 'ZCODE_STORAGE_DIR')?.trim()
    const path =
      saved === undefined
        ? resolveHomeDirOverride(process.env.ZCODE_STORAGE_DIR, tildeHome)
        : expandLeadingHomePath(saved, tildeHome)
    return agentSessionAccountHome(ZCODE_STRUCTURED_AGENT, path || join(homedir(), '.zcode'))
  }
}
