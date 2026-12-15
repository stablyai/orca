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

async function waitForScopeGone(unit: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await readScopeState(unit)
    if (state === 'gone' || state === null) {
      return
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}

/** Waits out a stop queued for the host scope; true when the host was being stopped. */
export async function waitOutHostScopeStop(hostScope: string): Promise<boolean> {
  if ((await readScopeState(hostScope)) !== 'stopping') {
    return false
  }
  // TimeoutStopSec=5s on the terminal slice, then again on the host scope.
  await waitForScopeGone(hostScope, 12_000)
  return true
}

/** A dead owner's death-watch has decided once its scope is gone; it polls the pid for up to 5s first. */
export async function deathWatchStoppedHost(
  ownerScope: string,
  hostScope: string
): Promise<boolean> {
  await waitForScopeGone(ownerScope, 6_000)
  return waitOutHostScopeStop(hostScope)
}
