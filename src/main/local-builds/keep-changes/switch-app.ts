import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess, spawnProcess } from '@orca/process-host'
import { withLaunchPath } from '../../shell-environment/hydrate-shell-path'
import { KeepChangesStop } from './keep-changes-stop'

/**
 * Runs after Orca quits, so it cannot use anything inside the app it replaces. Each move is undone
 * when the next one fails, and rollback waits for the new app to exit.
 */
const SWITCH_SCRIPT = `#!/bin/bash
# switch.sh <orca pid> <app> <new app> <where to keep the old app> <state folder> [orca arguments...]
pid=$1 app=$2 new=$3 keep=$4 state=$5; shift 5
failed="$state/failed.app"
finish() { echo "$1" >"$state/result"; }
idle() {
  local processes
  processes=$(ps -axww -o comm=) || return 1
  [ -n "$processes" ] || return 1
  case $'\\n'"$processes"$'\\n' in
    *$'\\n'"$app/Contents/MacOS/Orca"$'\\n'*) return 1 ;;
  esac
}
start() { open -n "$app" --args "$@"; }
for ((i = 0; i < 1200; i++)); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
if kill -0 "$pid" 2>/dev/null; then rm -rf "$new"; finish not-closed; exit 0; fi
if ! idle; then finish not-closed; exit 0; fi
trap '' HUP INT TERM
rm -rf "$state/opened" "$failed"
if ! mv "$app" "$keep"; then
  [ -d "$app" ] || mv "$keep" "$app"
  rm -rf "$new"; finish not-allowed; start "$@"; exit 0
fi
if ! mv "$new" "$app"; then
  mv "$keep" "$app"; rm -rf "$new"; finish not-allowed; start "$@"; exit 0
fi
finish switched
start "$@"
for ((i = 0; i < 360; i++)); do [ -e "$state/opened" ] && exit 0; sleep 0.5; done
# The launch might still finish. Never signal a process identified only by its path.
if ! idle; then finish not-closed; exit 0; fi
[ -e "$state/opened" ] && exit 0
if ! mv "$app" "$failed"; then finish not-allowed; exit 0; fi
if ! mv "$keep" "$app"; then
  mv "$failed" "$app"; finish not-allowed; exit 0
fi
rm -rf "$failed"
finish new-version-failed
start "$@"
`

/** The new window rendered, so the switch must not be undone. */
export async function confirmOpened(stateFolder: string): Promise<void> {
  await writeFile(join(stateFolder, 'opened'), '')
}

/** The last word the script wrote, or an empty string. */
export async function readSwitchResult(stateFolder: string): Promise<string> {
  return (await readFile(join(stateFolder, 'result'), 'utf8').catch(() => '')).trim()
}

/** Electron's own `rm` reads app.asar as a folder and cannot delete an app. */
export async function removeApp(path: string): Promise<void> {
  await runProcess({ program: '/bin/rm', args: ['-rf', path], timeoutMs: 5 * 60_000 }).catch(
    (error: unknown) => console.warn('[keep-changes] Could not remove an old app:', error)
  )
}

/** Copies the new app beside the current one, then waits outside Orca for it to quit. */
export async function scheduleSwitch(options: {
  appPath: string
  newAppPath: string
  keepPath: string
  stateFolder: string
  beforeLaunch: () => Promise<void>
  onGaveUp: () => void
}): Promise<void> {
  const { appPath, newAppPath, keepPath, stateFolder, onGaveUp } = options
  const staged = join(dirname(appPath), `.Orca-update-${process.pid}.app`)
  await removeApp(staged)
  // A clone on the same disk; cp falls back to copying across disks.
  const copied = await runProcess({
    program: '/bin/cp',
    args: ['-cRp', newAppPath, staged],
    timeoutMs: 10 * 60_000
  })
  if (copied.code !== 0) {
    await removeApp(staged)
    throw new KeepChangesStop('switch-failed', [copied.stderr.trim().split('\n').at(-1) ?? ''])
  }
  await mkdir(dirname(keepPath), { recursive: true })
  await mkdir(stateFolder, { recursive: true })
  await rm(join(stateFolder, 'result'), { force: true })
  const script = join(stateFolder, 'switch.sh')
  await writeFile(script, SWITCH_SCRIPT, { mode: 0o700 })
  try {
    await options.beforeLaunch()
  } catch (error) {
    await removeApp(staged)
    throw error
  }
  const child = spawnProcess({
    program: '/bin/bash',
    args: [
      script,
      String(process.pid),
      appPath,
      staged,
      keepPath,
      stateFolder,
      ...process.argv.slice(1)
    ],
    cwd: '/',
    env: withLaunchPath(process.env),
    stdio: 'ignore',
    detached: true
  })
  // It only ends while Orca still runs when Orca did not quit.
  child.once('exit', onGaveUp)
  child.once('error', onGaveUp)
  child.unref()
}
