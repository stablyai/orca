import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

// Why: Bun CLIs (OpenCode 1.x and forks) process.exit() with stdout still queued behind a full pipe,
// so any reader stall cut the listing; a file never pushes back, and `cat` writes it out blocking.
const FILE_BUFFERED_STDOUT_SCRIPT = [
  'out=$(mktemp) || exit 70',
  `trap 'rm -f "$out"' EXIT`,
  `trap 'exit 143' HUP INT TERM`,
  '"$@" >"$out"',
  'status=$?',
  'cat "$out" || exit 70',
  'exit $status'
].join('\n')

/** Runs a one-shot listing with its stdout in a temp file, replayed once the CLI exits. */
export function withFileBufferedStdout<T extends ProviderProcessLaunch>(
  launch: T,
  platform: NodeJS.Platform = process.platform
): T {
  if (platform === 'win32') {
    return launch
  }
  return {
    ...launch,
    command: '/bin/sh',
    args: ['-c', FILE_BUFFERED_STDOUT_SCRIPT, 'sh', launch.command, ...launch.args]
  }
}
