import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../../../shared/clipboard/remote-viewer-clipboard-env'

/** Pi's own opt-in to emit OSC 52 alongside its host clipboard write; inert for every other program. */
export const PI_CLIPBOARD_OSC52_ENV = 'PI_CLIPBOARD_OSC52'

const CODEX_WRAPPED_SHELLS: ReadonlySet<string> = new Set([
  'bash',
  'git-bash',
  'zsh',
  'fish',
  'pwsh',
  'powershell',
  'wsl'
])

function shellWrapsCodexLaunch(shellPath: string | undefined): boolean {
  const name = shellPath
    ?.replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.toLowerCase()
    .replace(/\.exe$/, '')
  // Absent shellPath uses Orca's default shell (zsh/bash/fish/PowerShell), all of which install the Codex wrapper.
  return !name || CODEX_WRAPPED_SHELLS.has(name)
}

/** Route TUI clipboard writes to remote viewers via OSC 52 instead of only the host's clipboard (#23530, #33937, #74772). */
export function applyRemoteViewerClipboardEnv(
  env: Record<string, string>,
  options: {
    launchAgent: TuiAgent | undefined
    viewerIsRemote: boolean
    /** True on a host desktop with authenticated paired remote clients that may later view this terminal (#74772). */
    hasPairedRemoteClients?: boolean
    /** False when the host desktop explicitly disabled OSC 52 clipboard writes. */
    hostAllowsOsc52Clipboard?: boolean
    /** Host shell path; wrapped shells scope SSH_CONNECTION to Codex alone on host-local launches. */
    shellPath?: string
    inheritedEnv?: NodeJS.ProcessEnv
  }
): void {
  const allowForPairedHost = options.hasPairedRemoteClients === true
  if (!options.viewerIsRemote && !allowForPairedHost) {
    return
  }
  const inherited = options.inheritedEnv ?? process.env
  // Daemons merge their inherited environment after assembly; respect existing values there too.
  const isSet = (key: string): boolean => env[key] !== undefined || inherited[key] !== undefined
  // Why every shell: users start pi by hand, and Pi emits OSC 52 alongside native host clipboard writes.
  if (!isSet(PI_CLIPBOARD_OSC52_ENV)) {
    env[PI_CLIPBOARD_OSC52_ENV] = '1'
  }
  // Host-local Codex switches from native clipboard to OSC 52 under the SSH marker; skip when host OSC 52 is off (#74772).
  if (!options.viewerIsRemote && options.hostAllowsOsc52Clipboard === false) {
    return
  }
  if (options.viewerIsRemote) {
    env[REMOTE_VIEWER_CLIPBOARD_ENV] = '1'
  } else if (env[REMOTE_VIEWER_CLIPBOARD_ENV] === undefined) {
    // Allow explicit per-agent opt-out (e.g. ORCA_REMOTE_VIEWER_CLIPBOARD=0) on host-local launches.
    env[REMOTE_VIEWER_CLIPBOARD_ENV] = '1'
  }
  // Why Codex only: a fake SSH session would change bare-shell prompts and tooling.
  // On host-local wrapped shells (bash/zsh/fish/PowerShell), let the Codex shell function scope SSH_CONNECTION to Codex alone so it never persists after Codex exits.
  const injectParentSshMarker = options.viewerIsRemote || !shellWrapsCodexLaunch(options.shellPath)
  if (
    injectParentSshMarker &&
    options.launchAgent === 'codex' &&
    env[REMOTE_VIEWER_CLIPBOARD_ENV] === '1' &&
    !isSet('SSH_CONNECTION') &&
    !isSet('SSH_TTY')
  ) {
    env.SSH_CONNECTION = CODEX_REMOTE_VIEWER_SSH_CONNECTION
  }
}
