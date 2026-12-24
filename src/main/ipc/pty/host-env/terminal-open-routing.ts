import { getWslCliCommandName } from '../../../cli/wsl/wsl-managed-cli'
import { applyTerminalOpenRelayEnv } from '../../../pty/shell-startup/terminal-open-relay-shim'
import { resolveTerminalBrowserCommand } from './terminal-browser-command'
import type { BuildPtyHostEnvOptions } from './types'

/** Where a terminal's "open this" calls go: URLs to the remote client's browser, local files also to a paired phone. */
export function applyTerminalOpenRouting(
  env: Record<string, string>,
  opts: BuildPtyHostEnvOptions,
  cliLauncher: string | null
): void {
  if (
    opts.routeBrowserOpensToClient === true &&
    env.BROWSER === undefined &&
    process.env.BROWSER === undefined
  ) {
    env.BROWSER = opts.isWsl
      ? getWslCliCommandName(opts.isPackaged)
      : resolveTerminalBrowserCommand(cliLauncher)
  }
  // A paired phone previews files that `open`/`xdg-open` show on this host.
  applyTerminalOpenRelayEnv(env, opts, cliLauncher)
}
