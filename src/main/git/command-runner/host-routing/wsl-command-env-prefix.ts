import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import {
  CHECKPOINT_IDENTITY_GIT_ENV,
  isRealAncestryGitEnv,
  OFFLINE_GIT_ENV,
  PATHSPEC_MODE_RESET_GIT_ENV
} from '../git-environment/git-process-env'
import type { ResolvedCommand } from './wsl-command-resolution'

const WSL_GIT_ZERO_RESET_ENV_KEYS = [
  'GIT_OPTIONAL_LOCKS',
  ...Object.keys(PATHSPEC_MODE_RESET_GIT_ENV)
]
const WSL_GIT_ZERO_RESET_ENV_KEY_SET: ReadonlySet<string> = new Set(WSL_GIT_ZERO_RESET_ENV_KEYS)

const WSL_CHECKPOINT_ENV_KEYS = [
  ...WSL_GIT_ZERO_RESET_ENV_KEYS,
  'GIT_INDEX_FILE',
  ...Object.keys(CHECKPOINT_IDENTITY_GIT_ENV)
] as const

/** Git settings direct WSL reads pass on the command line, so they need no login shell to reach the distro. */
export const WSL_DIRECT_GIT_FORWARDED_ENV: readonly string[] = [
  ...WSL_CHECKPOINT_ENV_KEYS,
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_GRAFT_FILE',
  ...Object.keys(OFFLINE_GIT_ENV)
]

const OFFLINE_GIT_ENV_VALUES: Readonly<Record<string, string>> = OFFLINE_GIT_ENV

// Host null-device spellings for an empty graft file; the guest only understands its own.
const HOST_NULL_DEVICES: ReadonlySet<string> = new Set(['/dev/null', '\\\\.\\nul', 'nul'])

/** Guest path for an explicit ancestry-pin empty graft override, or undefined otherwise. */
export function wslGuestGraftFile(env: NodeJS.ProcessEnv | undefined): string | undefined {
  if (!isRealAncestryGitEnv(env)) {
    return undefined
  }
  const value = env?.GIT_GRAFT_FILE
  return value !== undefined && HOST_NULL_DEVICES.has(value.toLowerCase()) ? '/dev/null' : undefined
}

export function wslGitForwardedEnvValue(
  key: string,
  env: NodeJS.ProcessEnv | undefined
): string | null {
  if (key === 'GIT_GRAFT_FILE') {
    return wslGuestGraftFile(env) ?? null
  }
  const value = env?.[key]
  if (value === undefined) {
    return null
  }
  if (
    // Pin real ancestry for explicit ancestry checks without leaking ambient host defaults into ordinary reads.
    (key === 'GIT_NO_REPLACE_OBJECTS' && value === '1' && isRealAncestryGitEnv(env)) ||
    value !== process.env[key] ||
    // Forward explicit `'0'` resets even when the host matches so WSL guest profiles cannot override them.
    (value === '0' && WSL_GIT_ZERO_RESET_ENV_KEY_SET.has(key)) ||
    (Object.hasOwn(OFFLINE_GIT_ENV_VALUES, key) && value === OFFLINE_GIT_ENV_VALUES[key]) ||
    // Checkpoint identity is an explicit override, not a host default; it must reach the guest verbatim.
    (Object.hasOwn(CHECKPOINT_IDENTITY_GIT_ENV, key) && value === CHECKPOINT_IDENTITY_GIT_ENV[key])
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

// Override object-store values after login profiles run, appending profile alternates.
export function wslGitObjectStorePrefix(env: NodeJS.ProcessEnv | undefined): string {
  const objectDirectory = env?.GIT_OBJECT_DIRECTORY
  const alternates = env?.GIT_ALTERNATE_OBJECT_DIRECTORIES
  // Forward only this quarantine's overrides, never inherited Windows-side paths.
  if (
    objectDirectory === undefined ||
    alternates === undefined ||
    objectDirectory === process.env.GIT_OBJECT_DIRECTORY
  ) {
    return ''
  }
  return (
    `GIT_OBJECT_DIRECTORY=${quotePosixShell(objectDirectory)} ` +
    `GIT_ALTERNATE_OBJECT_DIRECTORIES="\${GIT_ALTERNATE_OBJECT_DIRECTORIES:+$GIT_ALTERNATE_OBJECT_DIRECTORIES:}"${quotePosixShell(alternates)} `
  )
}

/** Prefix only the opt-in preparation; retain the resolver's original guest argv intact. */
export function withWslPreparation(
  command: ResolvedCommand,
  preparation: { script: string; args: string[] }
): ResolvedCommand {
  const execIndex = command.args.indexOf('--exec')
  const head = command.args.slice(0, execIndex + 1)
  const tail = command.args.slice(execIndex + 1)
  return {
    ...command,
    args: [
      ...head,
      '/bin/sh',
      '-c',
      preparation.script,
      'orca-generation',
      ...preparation.args,
      ...tail
    ]
  }
}
