import { win32 as pathWin32 } from 'node:path'
import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'

const POWERLEVEL10K_WIZARD_DISABLE_ENV = 'POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD'
const OH_MY_ZSH_AUTO_UPDATE_DISABLE_ENV = 'DISABLE_AUTO_UPDATE'

/** Interactive rc-file prompts block shell-ready and swallow the first bytes of a queued startup command. */
export function seedStartupPromptSuppressionEnv(
  env: Record<string, string>,
  options: { hasStartupCommand: boolean; shellPath: string; envToDelete?: readonly string[] }
): void {
  // Users can still run p10k configure manually; plain shells keep Oh-My-Zsh's update prompt.
  const keys = options.hasStartupCommand
    ? [POWERLEVEL10K_WIZARD_DISABLE_ENV, OH_MY_ZSH_AUTO_UPDATE_DISABLE_ENV]
    : [POWERLEVEL10K_WIZARD_DISABLE_ENV]
  for (const key of keys) {
    if (!options.envToDelete?.includes(key)) {
      env[key] ??= 'true'
    }
  }
  const wslKeys = keys.filter((key) => env[key] !== undefined)
  if (
    wslKeys.length > 0 &&
    process.platform === 'win32' &&
    pathWin32.basename(options.shellPath).toLowerCase() === 'wsl.exe'
  ) {
    addWslEnvKeys(env, wslKeys)
  }
}
