import { isAbsolute, resolve } from 'node:path'
import type { HandlerContext } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/connection/types'
import { writeStdoutLine } from '../output/stdout-line'

/** One `{ ok, result }` object on stdout for --json; plain text otherwise. */
export function printPluginResult(ctx: HandlerContext, result: unknown, text: string): void {
  // A reader that has gone is no failure: the work is already done.
  process.stdout.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE' && error.code !== 'EOF') {
      throw error
    }
  })
  writeStdoutLine(ctx.json ? JSON.stringify({ ok: true, result }, null, 2) : text)
}

export function requirePluginPathArg(ctx: HandlerContext, flag: string): string {
  const value = ctx.flags.get(flag)
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RuntimeClientError('invalid_argument', `Missing <${flag}>.`)
  }
  return value
}

/**
 * Authoring commands read and write the files of the machine that runs them. Why refuse a bridged
 * shell: there the CLI runs on the Orca host, so the caller's paths would name the wrong machine.
 */
export function resolveLocalPluginPath(
  ctx: HandlerContext,
  value: string,
  command: string
): string {
  rejectRemoteSelectionFlags(ctx.flags, `orca plugin ${command}; it works on local files`)
  if (process.env.ORCA_CLI_CWD) {
    throw new RuntimeClientError(
      'invalid_environment',
      `orca plugin ${command} works on the files of the machine that runs it, but this shell forwards orca to the Orca host. Write and check the plugin files on this machine directly, or run the command on the Orca host.`
    )
  }
  return isAbsolute(value) ? value : resolve(ctx.cwd, value)
}
