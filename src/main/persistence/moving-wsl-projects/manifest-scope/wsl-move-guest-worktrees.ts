// A project's worktrees and drive mounts, read inside its distro in one call.
import { isWslDistroRunning } from '../../../wsl/discovery/wsl-background-distro-gate'
import { runWslProcess } from '../../../wsl/execution/wsl-runner'
import type { WslGuestWorktrees } from './wsl-move-drive-workspaces'

const READ_TIMEOUT_MS = 10_000

export const GUEST_WORKTREES_SCRIPT = `repo=$1
shift
for letter in "$@"; do
  root=$(wslpath -u "$letter:\\\\" 2>/dev/null) && printf 'mount %s %s\\n' "$letter" "$root"
done
list=$(git -C "$repo" worktree list --porcelain) || exit 3
printf '%s\\n' "$list" | while IFS= read -r line; do
  case $line in
    'worktree '*)
      path=\${line#worktree }
      if [ -d "$path" ]; then printf 'here %s\\n' "$path"; else printf 'missing %s\\n' "$path"; fi ;;
  esac
done
echo end`

/** Null unless the whole answer arrived. */
export function parseGuestWorktrees(output: string): WslGuestWorktrees | null {
  const lines = output.replace(/\n$/, '').split('\n')
  if (lines.pop() !== 'end') {
    return null
  }
  const worktrees: { path: string; exists: boolean }[] = []
  const mounts = new Map<string, string>()
  for (const line of lines) {
    const row = /^(here|missing) (\/.*)$/.exec(line)
    const mount = /^mount ([A-Z]) (\/.*)$/.exec(line)
    if (row) {
      worktrees.push({ path: row[2], exists: row[1] === 'here' })
    } else if (mount) {
      mounts.set(mount[1], mount[2].replace(/(.)\/+$/, '$1'))
    }
  }
  return { worktrees, mounts }
}

/** Null too when the distro isn't running: this never starts it. */
export async function readGuestWorktrees(
  distro: string,
  linuxRepoPath: string,
  driveLetters: readonly string[]
): Promise<WslGuestWorktrees | null> {
  const result = await runWslProcess({
    distro,
    script: GUEST_WORKTREES_SCRIPT,
    args: [linuxRepoPath, ...driveLetters],
    loginPath: 'preferred',
    timeoutMs: READ_TIMEOUT_MS,
    canStart: () => isWslDistroRunning(distro, { startedAfter: performance.now() })
  })
  return result.code === 0 && !result.timedOut && !result.outputTruncated
    ? parseGuestWorktrees(result.stdout)
    : null
}
