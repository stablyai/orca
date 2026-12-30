import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { resolveExecutableCommand } from '#shared/shell/command-resolution/node-cli-command-resolution'

/**
 * Linux finds the default browser and its profile through the XDG directories a staged login
 * replaces. Writes an `xdg-open` that restores the caller's own values and returns its directory.
 */
export function writeSignInXdgOpen(
  directory: string,
  stagedKeys: readonly string[],
  userEnv: NodeJS.ProcessEnv = process.env
): string | null {
  const xdgOpen = resolveExecutableCommand('xdg-open', { pathEnv: userEnv.PATH })
  if (!xdgOpen) {
    return null
  }
  const restore = ['PATH', ...stagedKeys].map((key) => {
    const value = userEnv[key]
    return value === undefined ? `unset ${key}` : `export ${key}=${quotePosixShell(value)}`
  })
  const script = join(directory, 'xdg-open')
  mkdirSync(directory, { recursive: true })
  writeFileSync(
    script,
    ['#!/bin/sh', ...restore, `exec ${quotePosixShell(xdgOpen)} "$@"`, ''].join('\n'),
    { mode: 0o700 }
  )
  // On a noexec temp mount, OpenCode stops at a script it cannot run and opens no browser at all.
  return resolveExecutableCommand(script) ? directory : null
}
