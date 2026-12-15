import { runProcess } from '@orca/process-host'

type ScopeState = 'running' | 'stopping' | 'gone'

/** Null when systemd cannot answer, so callers never wait on an unknown state. */
async function readScopeState(unit: string): Promise<ScopeState | null> {
  const env = { ...process.env }
  delete env.DBUS_SESSION_BUS_ADDRESS
  const result = await runProcess({
    program: 'systemctl',
    args: ['--user', 'show', '-p', 'ActiveState', '-p', 'Job', unit],
    env,
    timeoutMs: 1_500,
    maxOutputBytes: 4096
  }).catch(() => null)
  if (!result || result.code !== 0 || result.timedOut) {
    return null
  }
  const state = /^ActiveState=(.*)$/m.exec(result.stdout)?.[1]
  if (state === 'inactive' || state === 'failed') {
    return 'gone'
  }
  // A stop queued behind the host's terminal slice leaves the scope active with a pending job.
  return state === 'deactivating' || /^Job=\S/m.test(result.stdout) ? 'stopping' : 'running'
}

/** True only once systemd reports the unit gone. */
async function waitForScopeGone(unit: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await readScopeState(unit)
    if (state !== 'running' && state !== 'stopping') {
      return state === 'gone'
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

async function awaitHostStopped(hostScope: string): Promise<void> {
  // TimeoutStopSec=5s on the terminal slice, then again on the host scope.
  if (!(await waitForScopeGone(hostScope, 12_000))) {
    throw new Error(`${hostScope} did not finish stopping`)
  }
}

/** Waits out a stop queued for the host scope; true when the host was being stopped and has exited. */
export async function waitOutHostScopeStop(hostScope: string): Promise<boolean> {
  if ((await readScopeState(hostScope)) !== 'stopping') {
    return false
  }
  await awaitHostStopped(hostScope)
  return true
}

/** A dead owner's death-watch has decided once its scope is gone; it polls the pid for up to 5s first. */
export async function deathWatchStoppedHost(
  ownerScope: string,
  hostScope: string
): Promise<boolean> {
  await waitForScopeGone(ownerScope, 6_000)
  // One read: a host already gone (stopped, or exited on its own) needs a fresh launch too.
  const state = await readScopeState(hostScope)
  if (state === 'stopping') {
    await awaitHostStopped(hostScope)
  }
  return state === 'stopping' || state === 'gone'
}
