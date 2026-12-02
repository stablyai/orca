import { buildPosixStdoutFence } from '../../../shared/shell/launch/posix-stdout-fence'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { runWslProcess } from '../../wsl/execution/wsl-runner'

const WSL_MANAGED_HOME_TIMEOUT_MS = 5_000

export type ValidateWslPath = (
  distro: string,
  script: string,
  input?: string,
  beforeSpawn?: () => Promise<void>
) => Promise<string>

export const validateWslPathInDistro: ValidateWslPath = async (
  distro,
  script,
  input,
  beforeSpawn
) => {
  const fence = buildPosixStdoutFence(script, 'WSL')
  const result = await runWslProcess({
    distro,
    loginPath: 'none',
    script: fence.command,
    shell: 'bash',
    timeoutMs: WSL_MANAGED_HOME_TIMEOUT_MS,
    input,
    beforeSpawn
  })
  const payload = fence.readStdout(result.stdout)
  if (result.code !== 0 || result.timedOut || result.outputTruncated || payload === null) {
    throw new Error(`The managed Codex home check in WSL ${distro} failed.`)
  }
  return payload
}

export function matchesWslManagedHomePath(path: string, accountId?: string): boolean {
  const root = '/.local/share/orca/codex-accounts/'
  return accountId === undefined
    ? path.includes(root) && path.endsWith('/home')
    : path.endsWith(`${root}${accountId}/home`)
}

// Use bash builtins so validating a second home doesn't start another guest process.
export const WSL_MANAGED_HOME_CHECK = [
  'unset CDPATH',
  'managed_root_real=',
  'if cd -P -- "${HOME%/}/.local/share/orca/codex-accounts" 2>/dev/null; then managed_root_real=$PWD; fi',
  'check_home() {',
  '  test -n "$managed_root_real" && cd -P -- "$1" 2>/dev/null || return 1',
  '  candidate_real=$PWD',
  '  test -f "$candidate_real/.orca-managed-home" || return 1',
  '  if test "$#" = 1; then',
  '    case "$candidate_real" in "$managed_root_real"/*/home) return 0 ;; *) return 1 ;; esac',
  '  fi',
  '  test "$candidate_real" = "$managed_root_real/$2/home" &&',
  '    test "$(<"$candidate_real/.orca-managed-home")" = "$2"',
  '}'
].join('\n')

export async function readWslCodexRemovalHomes(
  distro: string,
  accounts: readonly { linuxPath: string; accountId: string }[],
  requireRunning: () => Promise<void>
): Promise<{ guestHome: string; savedHomes: string[]; failed: boolean }> {
  const candidates = accounts.filter(
    ({ linuxPath, accountId }) =>
      linuxPath.startsWith('/') &&
      !linuxPath.includes('\0') &&
      !accountId.includes('\0') &&
      matchesWslManagedHomePath(linuxPath, accountId)
  )
  // Stdin avoids Windows' argv length limit. Each result slot survives an invalid candidate.
  const input = candidates
    .map(({ linuxPath, accountId }) => `${linuxPath}\0${accountId}\0`)
    .join('')
  const payload = await validateWslPathInDistro(
    distro,
    [
      WSL_MANAGED_HOME_CHECK,
      'printf "%s\\0" "$HOME"',
      "while IFS= read -r -d '' candidate && IFS= read -r -d '' expected; do",
      '  if check_home "$candidate" "$expected"; then printf "%s\\0" "$candidate_real"; else printf "\\0"; fi',
      'done'
    ].join('\n'),
    input,
    requireRunning
  )
  const [home, ...rows] = payload.split('\0')
  if (!home.startsWith('/') || rows.pop() !== '' || rows.length !== candidates.length) {
    throw new Error(`Invalid managed Codex home check result from WSL ${distro}.`)
  }
  const savedHomes = rows.filter((path) => path.startsWith('/'))
  return {
    guestHome: toWindowsWslPath(home, distro),
    savedHomes: savedHomes.map((path) => toWindowsWslPath(path, distro)),
    failed: savedHomes.length !== accounts.length
  }
}
