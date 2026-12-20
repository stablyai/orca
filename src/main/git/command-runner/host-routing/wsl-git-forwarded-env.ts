import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { OFFLINE_GIT_ENV, PATHSPEC_MODE_RESET_GIT_ENV } from '../git-environment/git-process-env'

const WSL_GIT_ZERO_RESET_ENV_KEYS = [
  'GIT_OPTIONAL_LOCKS',
  ...Object.keys(PATHSPEC_MODE_RESET_GIT_ENV)
]
const WSL_GIT_ZERO_RESET_ENV_KEY_SET: ReadonlySet<string> = new Set(WSL_GIT_ZERO_RESET_ENV_KEYS)

const WSL_POLICY_KEYS = new Set([
  'GIT_ALLOW_PROTOCOL',
  'GIT_TERMINAL_PROMPT',
  'GCM_INTERACTIVE',
  'GIT_ASKPASS',
  'SSH_ASKPASS'
])
const WSL_CHECKPOINT_ENV_KEYS = [
  ...WSL_GIT_ZERO_RESET_ENV_KEYS,
  'GIT_INDEX_FILE',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL'
] as const

/** Git settings direct WSL reads pass on the command line, so they need no login shell to reach the distro. */
export const WSL_DIRECT_GIT_FORWARDED_ENV: readonly string[] = [
  ...WSL_CHECKPOINT_ENV_KEYS,
  ...new Set([...Object.keys(OFFLINE_GIT_ENV), ...WSL_POLICY_KEYS])
]

const OFFLINE_GIT_ENV_VALUES: Readonly<Record<string, string>> = OFFLINE_GIT_ENV

export function wslGitForwardedEnvValue(
  key: string,
  env: NodeJS.ProcessEnv | undefined
): string | null {
  const value = env?.[key]
  if (value === undefined) {
    return null
  }
  if (
    WSL_POLICY_KEYS.has(key) ||
    value !== process.env[key] ||
    // Forward explicit `'0'` resets even when the host matches so WSL guest profiles cannot override them.
    (value === '0' && WSL_GIT_ZERO_RESET_ENV_KEY_SET.has(key)) ||
    (Object.hasOwn(OFFLINE_GIT_ENV_VALUES, key) && value === OFFLINE_GIT_ENV_VALUES[key])
  ) {
    return value
  }
  return null
}

// Forward caller-supplied Git overrides and explicit `'0'` resets into WSL without leaking non-zero host defaults.
// The offline pins go in the command too, so a login profile cannot re-enable lazy fetches.
export function wslGitCheckpointEnvPrefix(env: NodeJS.ProcessEnv | undefined): string {
  if (!env) {
    return ''
  }
  let prefix = ''
  for (const key of WSL_DIRECT_GIT_FORWARDED_ENV) {
    const value = wslGitForwardedEnvValue(key, env)
    if (value !== null) {
      prefix += `${key}=${quotePosixShell(value)} `
    }
  }
  return prefix
}
