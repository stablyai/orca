import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'

// npm's launchers are .cmd shims on Windows, which an agent CLI can only start through cmd.
const WINDOWS_CMD_SHIMS = new Set(['npx', 'npm', 'pnpm', 'pnpx', 'yarn'])
const WINDOWS_BATCH_EXTENSION = /\.(?:cmd|bat)$/i
const CMD_SPECIAL = /[&|<>^()%]/

/** Bare shim name (`npx`), or an explicit batch shim (`npx.cmd`, `C:\Program Files\nodejs\npx.cmd`). */
function windowsCmdShimKind(command: string): 'bare' | 'batch' | null {
  const lower = command.toLowerCase()
  if (WINDOWS_CMD_SHIMS.has(lower)) {
    return 'bare'
  }
  const base = lower.slice(Math.max(lower.lastIndexOf('\\'), lower.lastIndexOf('/')) + 1)
  return WINDOWS_BATCH_EXTENSION.test(base) &&
    WINDOWS_CMD_SHIMS.has(base.replace(WINDOWS_BATCH_EXTENSION, ''))
    ? 'batch'
    : null
}

/**
 * The arguments for `cmd /c <shim>` as config for a CLI that spawns through libuv (Node, Bun). cmd
 * reads the line twice (its own, then the shim's %*), so a special character outside quotes is
 * escaped twice; inside quotes `^` is literal. cmd toggles on every quote, even libuv's `\"`, and an
 * odd count carries into the next argument. A `%VAR%` inside quotes still expands: cmd can't escape it.
 */
export function cmdShimArguments(args: readonly string[]): string[] {
  let quoted = false
  return args.map((arg) => {
    const wrapped = arg === '' || /[ \t"]/.test(arg)
    if (wrapped) {
      quoted = !quoted
    }
    let escaped = ''
    for (const char of arg) {
      if (char === '"') {
        quoted = !quoted
      }
      escaped += !quoted && CMD_SPECIAL.test(char) ? `^^^${char}` : char
    }
    if (wrapped) {
      quoted = !quoted
    }
    return escaped
  })
}

/** A command server's program and args as a CLI that starts it with Node's spawn can run it. */
export async function cmdShimmedCommand(
  server: { command: string; args: readonly string[]; env?: Record<string, string> },
  platform: NodeJS.Platform = process.platform
): Promise<{ command: string; args: string[] }> {
  const { command, args } = server
  const shim = platform === 'win32' ? windowsCmdShimKind(command) : null
  if (!shim) {
    return { command, args: [...args] }
  }
  // Standalone pnpm and Scoop install an .exe. cmd reads its line once, so the shim's
  // double escape would corrupt it. It needs no cmd.
  if (shim === 'bare' && args.some((arg) => CMD_SPECIAL.test(arg))) {
    const env = overlayEnvironmentVariables(process.env, server.env, platform)
    const program = await resolveCommandOnLocalPath(command, { platform, env })
    if (program && /\.(exe|com)$/i.test(program)) {
      return { command: program, args: [...args] }
    }
  }
  // A spaced batch path is quoted by libuv; `@` stops cmd /c from stripping its outer quotes.
  const prefix = shim === 'batch' && /[ \t"]/.test(command) ? ['/c', '@', command] : ['/c', command]
  return { command: 'cmd', args: [...prefix, ...cmdShimArguments(args)] }
}
