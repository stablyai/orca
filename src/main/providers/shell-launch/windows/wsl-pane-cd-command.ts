import { toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { APP_NAME } from '../../../../shared/quibo/branding'

const DRIVE_PATH = /^([A-Za-z]):[/\\]/

// Last resort for every pane: a missing mount or folder must not close the terminal.
const HOME_FALLBACK = 'cd "$HOME" 2>/dev/null || cd /'

/**
 * `cd` that opens a WSL pane. A drive cwd asks the distro for its mount (`[automount] root` may not
 * be /mnt/), then tries the default /mnt/<letter> spelling, then $HOME. Other cwds are literal.
 */
export function buildWslPaneCdCommand(cwd: string | null): string {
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
  return (
    `{ orca_drive=$(wslpath -u '${letter.toUpperCase()}:\\' 2>/dev/null) && ` +
    `case "$orca_drive" in /*) ;; *) false ;; esac && cd "\${orca_drive%/}"${quotePosixShell(tail)} 2>/dev/null || ` +
    `cd ${quotePosixShell(defaultPath)} 2>/dev/null || ` +
    `{ echo "${APP_NAME} could not open the project folder in this WSL distro; starting in your home folder." >&2; ${HOME_FALLBACK}; }; }`
  )
}
