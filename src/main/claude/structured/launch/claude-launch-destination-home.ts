import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'

/** System provenance preserves the explicit agent overlay; managed provenance pins its own home. */
export function claudeLaunchDestinationHome<T extends string | undefined>(
  preparation: Pick<ClaudeRuntimeAuthPreparation, 'provenance' | 'configDir'>,
  launchEnv: NodeJS.ProcessEnv,
  systemDefaultHome: T,
  platform: NodeJS.Platform = process.platform
): string | T {
  return preparation.provenance === 'system'
    ? readEnvironmentVariable(launchEnv, 'CLAUDE_CONFIG_DIR', platform)?.trim() || systemDefaultHome
    : preparation.configDir
}
