import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { withGatewayGitRewrites } from './credential-gateway-git-rewrites'
import { gitCredentialPromptGuardEnv } from '../../../../shared/git/commands/git-credential-prompt-env'
import { UNTRANSLATED_GIT_OUTPUT_ENV } from '../../../../shared/git/commands/git-output-locale'

export type GitEnvRecipe = {
  optionalLocksDisabled?: true
  nonInteractive?: true
  untranslatedOutput?: true
}

/** Compose a standard Git env from `baseEnv` using only the pure builders in this module. */
export function applyGitEnvRecipe(
  recipe: GitEnvRecipe,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  let next: NodeJS.ProcessEnv
  if (recipe.nonInteractive) {
    next = nonInteractiveGitEnv(baseEnv, platform)
  } else if (recipe.untranslatedOutput) {
    next = untranslatedGitOutputEnv(baseEnv)
  } else {
    next = { ...baseEnv }
  }
  if (recipe.optionalLocksDisabled) {
    next.GIT_OPTIONAL_LOCKS = '0'
  }
  return next
}

export function gitOptionalLocksDisabledEnv(
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return {
    ...env,
    GIT_OPTIONAL_LOCKS: '0'
  }
}

/** Git 2.45+ skips partial-clone lazy fetches. On any Git an empty allow list names no transport,
 * so an older Git's lazy fetch child is refused before it connects or scans alternates. */
export const OFFLINE_GIT_ENV = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }

/** For reads that must never reach a remote. */
export function offlineGitEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next = { ...env, ...OFFLINE_GIT_ENV }
  if (platform === 'win32') {
    addWslEnvKeys(next, Object.keys(OFFLINE_GIT_ENV))
  }
  return next
}

/** Pin Git diagnostics to English so parsers work under any user locale. */
export function untranslatedGitOutputEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, ...UNTRANSLATED_GIT_OUTPUT_ENV }
}

export function promptGuardGitEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return gitCredentialPromptGuardEnv(untranslatedGitOutputEnv(env), platform)
}

/** Guard PTYs/hooks without locale pins, which would affect every shell child. */
export function promptGuardShellEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return gitCredentialPromptGuardEnv(env, platform)
}

/** Prevent unattended credential prompts; preserve caller askpass/SSH overrides. */
export function nonInteractiveGitEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next = withGatewayGitRewrites(promptGuardGitEnv(env, platform))
  if (platform === 'win32') {
    // Decode wsl.exe launch errors as UTF-8 rather than its default UTF-16LE.
    next.WSL_UTF8 = '1'
  }
  if (!next.GIT_SSH_COMMAND && !next.GIT_SSH) {
    next.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
    if (platform === 'win32') {
      // Forward only our SSH override; caller values may be Windows-specific.
      addWslEnvKeys(next, ['GIT_SSH_COMMAND'])
    }
  }
  return next
}
