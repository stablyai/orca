import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

// Why: Bun CLIs (OpenCode 1.x and forks) process.exit() with stdout still queued behind a full pipe,
// so any reader stall cut the listing. A file never pushes back; it is unlinked once open, so even
// SIGKILL leaves nothing behind, and a watchdog stops the group once it outgrows the runner's cap
// (`head` reads, so fd 5 advances; GNU `wc -c` on the fd would only fstat and recount).
const FILE_BUFFERED_STDOUT_SCRIPT = [
  'limit=$1',
  'shift',
  'tools() { PATH=/usr/bin:/bin "$@"; }',
  'out=$(tools mktemp) || exit 70',
  'exec 3>"$out" 4<"$out" 5<"$out"',
  'tools rm -f "$out"',
  '(size=0; while tools sleep 1; do size=$((size + $(tools head -c $((limit - size + 1)) <&5 | tools wc -c))); [ "$size" -le "$limit" ] || kill -TERM 0; done) >/dev/null 2>&1 3>&- 4<&- &',
  'watchdog=$!',
  'exec 5<&-',
  // Outlives the watchdog's group TERM to replay past the cap; `''` would be inherited by the CLI.
  'trap : TERM',
  '"$@" >&3 3>&- 4<&-',
  'status=$?',
  '{ kill "$watchdog" && wait "$watchdog"; } 2>/dev/null',
  'exec 3>&-',
  'tools cat <&4 || exit 70',
  'exit "$status"'
].join('\n')

/** Runs a one-shot listing with its stdout in a temp file, replayed once the CLI exits. */
export function withFileBufferedStdout<T extends ProviderProcessLaunch>(
  launch: T,
  maxOutputBytes: number,
  platform: NodeJS.Platform = process.platform
): T {
  if (platform === 'win32') {
    return launch
  }
  return {
    ...launch,
    command: '/bin/sh',
    args: [
      '-c',
      FILE_BUFFERED_STDOUT_SCRIPT,
      'sh',
      String(maxOutputBytes),
      launch.command,
      ...launch.args
    ]
  }
}
