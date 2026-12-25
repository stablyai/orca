import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { gitCredentialPromptGuardEnv } from '../../../../shared/git/commands/git-credential-prompt-env'
import { UNTRANSLATED_GIT_OUTPUT_ENV } from '../../../../shared/git/commands/git-output-locale'
import { withoutWin32OpenSshFdStateEnv } from '../../../../shared/shell/launch/win32-openssh-fd-state-env'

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
    next = baseGitProcessEnv(baseEnv, platform)
  } else {
    next = withoutWin32OpenSshFdStateEnv(baseEnv, platform)
  }
  if (recipe.optionalLocksDisabled) {
    next.GIT_OPTIONAL_LOCKS = '0'
  }
  return next
}

export function gitOptionalLocksDisabledEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return {
    ...withoutWin32OpenSshFdStateEnv(env, platform),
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
  const next = { ...withoutWin32OpenSshFdStateEnv(env, platform), ...OFFLINE_GIT_ENV }
  if (platform === 'win32') {
    addWslEnvKeys(next, Object.keys(OFFLINE_GIT_ENV))
  }
  return next
}

/** Checkpoint commits carry an explicit identity; the value must win over a same-valued host env. */
export const CHECKPOINT_IDENTITY_GIT_ENV = {
  GIT_AUTHOR_NAME: 'Orca',
  GIT_AUTHOR_EMAIL: 'checkpoints@orca.local',
  GIT_COMMITTER_NAME: 'Orca',
  GIT_COMMITTER_EMAIL: 'checkpoints@orca.local'
}

/** An inherited pathspec mode would reinterpret every pathspec Orca writes; GIT_LITERAL_PATHSPECS=1 makes `:(literal)` match nothing. */
export const PATHSPEC_MODE_RESET_GIT_ENV = {
  GIT_LITERAL_PATHSPECS: '0',
  GIT_GLOB_PATHSPECS: '0',
  GIT_NOGLOB_PATHSPECS: '0',
  GIT_ICASE_PATHSPECS: '0'
} as const

/** Base env for every local Git child: English diagnostics for parsers, default pathspec semantics. */
export function baseGitProcessEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return {
    ...withoutWin32OpenSshFdStateEnv(env, platform),
    ...UNTRANSLATED_GIT_OUTPUT_ENV,
    ...PATHSPEC_MODE_RESET_GIT_ENV
  }
}

export function promptGuardGitEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return gitCredentialPromptGuardEnv(baseGitProcessEnv(env, platform), platform)
}

/** Guard PTYs/hooks without locale pins, which would affect every shell child. */
export function promptGuardShellEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return gitCredentialPromptGuardEnv(withoutWin32OpenSshFdStateEnv(env, platform), platform)
}

/** Prevent unattended credential prompts; preserve caller askpass/SSH overrides. */
export function nonInteractiveGitEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next = promptGuardGitEnv(env, platform)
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
