import { spawnProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { resolveWslInteropSpawnCwd } from '../../../wsl/execution/wsl-interop-spawn-directory'

/** Start the in-distro poll script; process-host applies the internal distro allowlist. */
export function spawnWslWatcherProcess(
  distro: string,
  linuxPath: string
): ChildProcessWithoutNullStreams {
  return spawnProcess({
    program: windowsSystem32Binary('wsl.exe'),
    args: ['-d', distro, '--exec', 'sh', '-s', '--', linuxPath],
    stdio: 'pipe',
    // Inherited cwd may be a deleted worktree, causing spawn wsl.exe ENOENT (#16463).
    cwd: resolveWslInteropSpawnCwd()
  })
}

const POLL_INTERVAL_SECONDS = 2

function quoteSafeFindName(name: string): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new Error(`Unsupported WSL watcher ignore name: ${name}`)
  }
  return `'${name}'`
}

function buildPruneExpression(ignoreDirs: readonly string[]): string {
  if (ignoreDirs.length === 0) {
    return ''
  }
  const names = ignoreDirs.map((name) => `-name ${quoteSafeFindName(name)}`).join(' -o ')
  return `\\( -type d \\( ${names} \\) -prune \\) -o`
}

/** The in-distro poll: one NUL-framed snapshot of the root every POLL_INTERVAL_SECONDS. */
export function buildSnapshotScript(ignoreDirs: readonly string[]): string {
  const prune = buildPruneExpression(ignoreDirs)
  return [
    'set -efu',
    'root=$1',
    'while :; do',
    "  printf '\\000\\036\\000'",
    '  if [ -d "$root" ]; then',
    `    find "$root" -mindepth 1 -maxdepth 2 ${prune} -printf '%y\\t%T@\\t%p\\0' 2>/dev/null || true`,
    '  fi',
    "  printf '\\000\\037\\000'",
    `  sleep ${POLL_INTERVAL_SECONDS} || exit 0`,
    'done'
  ].join('\n')
}
