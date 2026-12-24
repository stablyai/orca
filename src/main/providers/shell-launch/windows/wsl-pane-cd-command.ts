import { toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'

const DRIVE_PATH = /^([A-Za-z]):[/\\]/

// Last resort for every pane: a missing mount or folder must not close the terminal.
const HOME_FALLBACK = 'cd "$HOME" 2>/dev/null || cd /'

/**
 * `cd` that opens a WSL pane. A drive cwd asks the distro for its mount (`[automount] root` may not
 * be /mnt/), then tries the default /mnt/<letter> spelling, then $HOME. Other cwds are literal.
 */
export function buildWslPaneCdCommand(cwd: string | null, required = false): string {
  const failure = cwd
    ? `printf '%s\\n' ${quotePosixShell(`Orca could not open "${cwd}" in this WSL distro.`)} >&2; exit 1`
    : 'echo "Orca could not resolve the project folder in this WSL distro." >&2; exit 1'
  if (cwd === null) {
    if (required) {
      return `{ ${failure}; }`
    }
    // No drive cwd: keep the old /mnt/c start without asking the distro for a mount.
    return `{ cd /mnt/c 2>/dev/null || ${HOME_FALLBACK}; }`
  }
  const drive = DRIVE_PATH.exec(cwd)
  if (!drive) {
    const change = `cd ${quotePosixShell(cwd)}`
    return required ? `{ ${change} || { ${failure}; }; }` : change
  }
  const letter = drive[1].toLowerCase()
  const defaultPath = toLinuxPath(cwd)
  const tail = defaultPath.slice(`/mnt/${letter}`.length) || '/'
  const change =
    `orca_drive=$(wslpath -u '${letter.toUpperCase()}:\\' 2>/dev/null) && ` +
    `case "$orca_drive" in /*) ;; *) false ;; esac && cd "\${orca_drive%/}"${quotePosixShell(tail)} 2>/dev/null`
  const changeOrDefault = `${change} || cd ${quotePosixShell(defaultPath)} 2>/dev/null`
  if (required) {
    return `{ ${changeOrDefault} || { ${failure}; }; }`
  }
  return (
    `{ ${changeOrDefault} || ` +
    `{ echo "Orca could not open the project folder in this WSL distro; starting in your home folder." >&2; ${HOME_FALLBACK}; }; }`
  )
}
