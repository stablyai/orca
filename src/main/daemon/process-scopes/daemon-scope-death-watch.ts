import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { ProcessSpec } from '@orca/process-host/process-spec'

// The pipe closes even on SIGKILL; a live/reused owner PID always vetoes cleanup.
export const SCOPE_DEATH_WATCH_SCRIPT = `
trap '' TERM
cat >/dev/null
attempt=0
while [ -d "/proc/$1" ]; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 50 ] || exit 0
  sleep 0.1 || exit 0
done
owned=
while IFS= read -r cgroup; do
  case "$cgroup" in
    0::*"/$2"|*:name=systemd:*"/$2") owned=1 ;;
  esac
done < /proc/self/cgroup
[ "$owned" = 1 ] || exit 0
snapshot="$3.stopping.$2"
if [ -n "$3" ] && ln -- "$3" "$snapshot" 2>/dev/null; then
  owner=
  host_scope=
  IFS=' ' read -r owner host_scope < "$snapshot" 2>/dev/null || true
  if [ "$owner" = "$2" ]; then
    case "$host_scope" in
      orca-terminal-host-*.scope) systemctl --user --no-block stop "$host_scope" ;;
    esac
  fi
  rm -f -- "$snapshot"
fi
exec systemctl --user --no-block stop "$2"
`

// A link after the owner's atomic rename sees the new claim. Earlier links last through stop submission.
export async function isTerminalHostStopPending(
  ownerFile: string,
  scope: string
): Promise<boolean> {
  const directory = dirname(ownerFile)
  const prefix = `${basename(ownerFile)}.stopping.`
  for (const name of await readdir(directory)) {
    if (!name.startsWith(prefix)) {
      continue
    }
    const snapshot = await readFile(join(directory, name), 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
        return null
      }
    )
    const [owner, host] = snapshot?.trim().split(/\s+/) ?? []
    if (owner === name.slice(prefix.length) && host === scope) {
      return true
    }
  }
  return false
}

type ScopeDeathWatchOptions = {
  /** Stopping the owned daemon scope also reaps its bound terminal slice. */
  daemonScope: string | null
  ownerFilePath?: string | null
  log: (event: string, details?: Record<string, unknown>) => void
  spawn?: (spec: ProcessSpec) => ChildProcess
}

export function scopeSystemctlEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.DBUS_SESSION_BUS_ADDRESS
  return env
}

export function startDaemonScopeDeathWatch(options: ScopeDeathWatchOptions): ChildProcess | null {
  const { daemonScope: unit, ownerFilePath, log } = options
  if (!unit) {
    return null
  }
  try {
    const child = (options.spawn ?? spawnProcess)({
      program: '/bin/sh',
      args: [
        '-c',
        SCOPE_DEATH_WATCH_SCRIPT,
        'orca-daemon-scope-watch',
        String(process.pid),
        unit,
        ownerFilePath ?? ''
      ],
      env: scopeSystemctlEnv(),
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    child.on('error', (error) => log('scope-death-watch-error', { message: error.message }))
    child.stdin?.on('error', (error: Error) =>
      log('scope-death-watch-pipe-error', { message: error.message })
    )
    child.on('exit', (code, signal) => {
      child.stdin?.destroy()
      log('scope-death-watch-exit', { code, signal })
    })
    child.unref()
    return child
  } catch (error) {
    log('scope-death-watch-error', { message: String(error) })
    return null
  }
}
