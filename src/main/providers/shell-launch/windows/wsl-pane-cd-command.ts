import { toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'

const DRIVE_PATH = /^([A-Za-z]):[/\\]/

// Last resort for every pane: a missing mount or folder must not close the terminal.
const HOME_FALLBACK = 'cd "$HOME" 2>/dev/null || cd /'

/**
 * Shell function: whether the folder just entered is on Windows drive `letter`. A distro can have a
 * folder of its own there or mount one over it. The kernel names the folder's mount through an open
 * file; where it doesn't (WSL 1), the folder counts as the drive's. Behind a symlink any drive will do.
 * A share mounted at the drive's own folder (`$1`), or behind a link there, counts too: WSL never
 * mounts network drives itself. The kernel writes a space in a mount's folder as \040.
 */
function onDriveFunction(letter: string): string {
  return `orca_unescape() {
  orca_todo=$1 orca_text=
  while :; do
    case "$orca_todo" in *\\\\[0-7][0-7][0-7]*) ;; *) break ;; esac
    orca_text=$orca_text\${orca_todo%%\\\\*} orca_todo=\${orca_todo#*\\\\}
    orca_char=$(printf "\\\\\${orca_todo%"\${orca_todo#???}"}x")
    orca_text=$orca_text\${orca_char%x} orca_todo=\${orca_todo#???}
  done
  orca_text=$orca_text$orca_todo
}
orca_on_drive() {
  orca_mount=$(while read -r orca_key orca_value; do
    [ "$orca_key" != mnt_id: ] || echo "$orca_value"
  done 2>/dev/null 9<. </proc/self/fdinfo/9)
  while read -r orca_id orca_parent orca_device orca_root orca_point orca_rest; do
    [ "$orca_id" = "$orca_mount" ] || continue
    orca_rest=\${orca_rest#* - }
    case "$orca_rest" in "cifs "*|"smb3 "*)
      orca_unescape "$orca_point"
      orca_point=$orca_text
      orca_real=$(cd "$1" && pwd -P)
      [ "$orca_real" = "$1" ] || case "$orca_real/" in "$orca_point"/*) return 0 ;; esac
      [ "$orca_point" = "$1" ]; return ;;
    esac
    case "$orca_rest" in "drvfs "*|"virtiofs "*|"9p "*aname=drvfs*) ;; *) return 1 ;; esac
    [ "$(pwd -P)" = "$PWD" ] || return 0
    [ "$orca_root" = / ] || return 1
    case "\${orca_rest#* }" in [${letter}${letter.toUpperCase()}]:*) ;; [A-Za-z]:*) return 1 ;; esac
    return 0
  done 2>/dev/null </proc/self/mountinfo
  return 0
}`
}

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
  const upper = letter.toUpperCase()
  const defaultPath = toLinuxPath(cwd)
  const tail = defaultPath.slice(`/mnt/${letter}`.length) || '/'
  return `{ ${onDriveFunction(letter)}
orca_other=
orca_open() { cd "$1$2" 2>/dev/null || return 1; orca_on_drive "$1" || { orca_other=$PWD; return 1; }; }
{ orca_drive=$(wslpath -u '${upper}:\\' 2>/dev/null) && case "$orca_drive" in /*) ;; *) false ;; esac && orca_open "\${orca_drive%/}" ${quotePosixShell(tail)}; } ||
orca_open /mnt/${letter} ${quotePosixShell(tail)} || {
  if [ -n "$orca_other" ]; then
    printf '%s\\n' "Orca did not open $orca_other: in this WSL distro it is not the folder on your Windows drive ${upper}:. Starting in your home folder." >&2
  else
    echo "Orca could not open the project folder in this WSL distro; starting in your home folder." >&2
  fi
  ${HOME_FALLBACK}
}; }`
}
