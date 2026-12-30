import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import type { ResolvedCommand } from './wsl-command-resolution'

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
