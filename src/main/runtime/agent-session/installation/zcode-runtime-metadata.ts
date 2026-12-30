import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { resolveHomeDirOverride } from '../../../filesystem/home-path-expansion'
import { supportsSupervisedProviderChildLocation } from '../../../provider-process/supervised-provider-child-location'
import { ZCODE_STRUCTURED_AGENT } from '../../../zcode/structured/launch/zcode-structured-agent-definition'
import { resolveZcodeRuntime } from '../../../zcode/structured/launch/zcode-runtime-resolution'
import {
  zcodeDatabaseOverride,
  zcodeStorageHome
} from '../../../zcode/structured/launch/zcode-session-storage'
import { ZCODE_SESSION_HISTORY } from '../../../zcode/structured/zcode-session-history'
import { ZCODE_TRANSCRIPT_IMPORT } from '../../../zcode/structured/zcode-transcript-import'
import { lazyModelCatalogProbe } from '../model-catalog/lazy-model-catalog-probe'
import type { StructuredAgentRuntimeMetadata } from './structured-agent-runtime-registration-types'

export const ZCODE_RUNTIME_METADATA: StructuredAgentRuntimeMetadata = {
  definition: ZCODE_STRUCTURED_AGENT,
  modelCatalog: (context) => ({
    kind: 'probe',
    listingNamesConfiguredModel: true,
    probe: lazyModelCatalogProbe(
      async () =>
        (
          await import('../../../zcode/structured/catalog/zcode-model-catalog-probe')
        ).createZcodeModelCatalogProbe({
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
  resolveAccountHome: async ({ launchEnv }, services) => {
    const hostEnv = await services.hostLaunchEnvironment('zcode').catch(() => ({}))
    const effectiveEnv = { ...hostEnv, ...launchEnv }
    const tildeHome = resolveAbsoluteDirOverride(
      readEnvironmentVariable(effectiveEnv, process.platform === 'win32' ? 'USERPROFILE' : 'HOME'),
      homedir()
    )
    const rawStorageDir =
      readEnvironmentVariable(launchEnv, 'ZCODE_STORAGE_DIR') ??
      readEnvironmentVariable(hostEnv, 'ZCODE_STORAGE_DIR') ??
      process.env.ZCODE_STORAGE_DIR
    const resolved = resolveHomeDirOverride(rawStorageDir, tildeHome)
    return zcodeStorageHome(
      resolved || join(tildeHome, '.zcode'),
      zcodeDatabaseOverride(effectiveEnv) ?? zcodeDatabaseOverride(process.env)
    )
  }
}
