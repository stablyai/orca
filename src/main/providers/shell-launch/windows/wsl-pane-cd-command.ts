import { toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'

const DRIVE_PATH = /^([A-Za-z]):[/\\]/

// Last resort for every pane: a missing mount or folder must not close the terminal.
const HOME_FALLBACK = 'cd "$HOME" 2>/dev/null || cd /'

// A drive-root agent may not fall back: $HOME can itself fall back to /, outside the workspace.
const REFUSE_AGENT_FALLBACK =
  'echo "Orca could not open the project drive in this WSL distro, so the agent was not started." >&2; exit 1'

/**
 * `cd` that opens a WSL pane. A drive cwd asks the distro for its mount (`[automount] root` may not
 * be /mnt/), then tries the default /mnt/<letter> spelling, then $HOME. Other cwds are literal.
 * With `refuseFallback`, a drive cwd that cannot be opened ends the pane instead.
 */
export function buildWslPaneCdCommand(
  cwd: string | null,
  options: { refuseFallback?: boolean } = {}
): string {
  if (cwd === null) {
    // No drive cwd: keep the old /mnt/c start without asking the distro for a mount.
    return `{ cd /mnt/c 2>/dev/null || ${HOME_FALLBACK}; }`
  }
  const drive = DRIVE_PATH.exec(cwd)
  if (!drive) {
    return `cd ${quotePosixShell(cwd)}`
  }
  const letter = drive[1].toLowerCase()
  const defaultPath = toLinuxPath(cwd)
  const tail = defaultPath.slice(`/mnt/${letter}`.length) || '/'
  const onFailure = options.refuseFallback
    ? REFUSE_AGENT_FALLBACK
    : `echo "Orca could not open the project folder in this WSL distro; starting in your home folder." >&2; ${HOME_FALLBACK}`
  return (
    `{ orca_drive=$(wslpath -u '${letter.toUpperCase()}:\\' 2>/dev/null) && ` +
    `case "$orca_drive" in /*) ;; *) false ;; esac && cd "\${orca_drive%/}"${quotePosixShell(tail)} 2>/dev/null || ` +
    `cd ${quotePosixShell(defaultPath)} 2>/dev/null || ` +
    `{ ${onFailure}; }; }`
  )
}
