import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { isRealAncestryGitEnv } from '../git-environment/git-process-env'
import type { ResolvedCommand } from './wsl-command-resolution'

// Host null-device spellings for an empty graft file; the guest only understands its own.
const HOST_NULL_DEVICES: ReadonlySet<string> = new Set(['/dev/null', '\\\\.\\nul', 'nul'])

// Repository-selection overrides that a guest login profile could export after Windows cleanup.
const ANCESTRY_UNSET_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_SHALLOW_FILE'
] as const

/** Unset guest repository-selection overrides after login profiles run for ancestry checks. */
export function wslAncestryUnsetPrefix(env: NodeJS.ProcessEnv | undefined): string {
  return isRealAncestryGitEnv(env)
    ? `env ${ANCESTRY_UNSET_ENV_KEYS.map((key) => `-u ${key}`).join(' ')} `
    : ''
}

/** Forwarded value for ancestry-rewrite keys, or undefined for unrelated keys. */
export function wslAncestryEnvValue(
  key: string,
  env: NodeJS.ProcessEnv | undefined
): string | null | undefined {
  if (key === 'GIT_GRAFT_FILE') {
    const value = env?.GIT_GRAFT_FILE
    return isRealAncestryGitEnv(env) &&
      value !== undefined &&
      HOST_NULL_DEVICES.has(value.toLowerCase())
      ? '/dev/null'
      : null
  }
  if (key === 'GIT_NO_REPLACE_OBJECTS' && isRealAncestryGitEnv(env) && env?.[key] === '1') {
    return '1'
  }
  return undefined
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

/** Combined object-store and ancestry-unset shell prefix for WSL Git invocations. */
export function wslGitCommandPrefix(env: NodeJS.ProcessEnv | undefined): string {
  return `${wslGitObjectStorePrefix(env)}${wslAncestryUnsetPrefix(env)}`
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
