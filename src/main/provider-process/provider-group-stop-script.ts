import {
  CLAUDE_REFRESH_POLL_MS,
  CLAUDE_REFRESH_STALE_MS,
  CLAUDE_REFRESH_WAIT_MS
} from '../claude-accounts/runtime-auth/claude-refresh-lock'

/** The standalone supervisor must also protect a refresh when the owner is already gone. */
export function providerGroupStopScript(reapTimeoutMs: number): string {
  return `
let refreshBudget = ${CLAUDE_REFRESH_WAIT_MS}
// The detached child leads a new session. Record the start of each process in its group.
const groupMembers = (timeout = 250) => {
  const members = new Map()
  try {
    const select = process.platform === 'linux' ? ['-s', String(child.pid)] : ['-ax']
    const rows = require('node:child_process').execFileSync('/bin/ps', [...select, '-o', 'pgid=,pid=,lstart='], {
      encoding: 'utf8', timeout, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
      env: { LC_ALL: 'C', TZ: 'UTC0' }
    })
    for (const row of rows.trim().split('\\n')) {
      const [group, pid, ...date] = row.trim().split(/\\s+/)
      if (Number(group) !== child.pid || !(Number(pid) > 0) || date.length !== 5) continue
      const started = Date.parse(date.join(' ') + ' UTC')
      if (started > 0) members.set(Number(pid), started)
    }
  } catch {}
  return members
}
const ownsSurvivingHelper = (exitedAt) => {
  const leaderStart = refreshMembers.get(child.pid)
  const survivors = groupMembers()
  if (survivors.has(child.pid)) return false
  for (const [pid, started] of survivors) {
    if (refreshMembers.get(pid) === started) return true
    if (leaderStart && started >= leaderStart && started <= exitedAt) return true
  }
  return false
}
let refreshPending, cancelRefresh, refreshMembers
const waitForRefresh = () => {
  if (refreshPending) return refreshPending
  if (providerExited || refreshBudget < 1) return
  const beforeSnapshot = performance.now()
  refreshMembers = groupMembers(Math.min(250, Math.floor(refreshBudget)))
  refreshBudget -= performance.now() - beforeSnapshot
  if (refreshBudget <= 0) return
  const start = performance.now()
  refreshPending = new Promise(resolve => {
    let sleep, done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(deadline)
      clearTimeout(sleep)
      refreshBudget -= performance.now() - start
      cancelRefresh = refreshPending = undefined
      resolve()
    }
    cancelRefresh = finish
    const deadline = setTimeout(finish, refreshBudget)
    const probe = async () => {
      if (done || performance.now() - start >= refreshBudget) return finish()
      try {
        const lock = await require('node:fs/promises').lstat(spec.claudeRefreshLock)
        if (done || performance.now() - start >= refreshBudget || lock.isSymbolicLink() ||
            Date.now() - lock.mtimeMs > ${CLAUDE_REFRESH_STALE_MS}) return finish()
        sleep = setTimeout(probe, ${CLAUDE_REFRESH_POLL_MS})
      } catch { finish() }
    }
    void probe()
  })
  return refreshPending
}
const providerGroupExists = () => {
  if (!child.pid) return false
  try { process.kill(-child.pid, 0); return true } catch (error) { return Boolean(error && error.code !== 'ESRCH') }
}
const waitForProviderGroupExit = async (timeoutMs, stopWaiting = () => false) => {
  const deadline = Date.now() + timeoutMs
  while (providerGroupExists()) {
    if (Date.now() >= deadline || stopWaiting()) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return true
}
const reapOwnedProviderGroup = async (exitedAt) => {
  if (!child.pid) return false
  const interrupted = providerExited && Boolean(cancelRefresh)
  if (interrupted) cancelRefresh()
  if (!providerExited && spec.claudeRefreshLock) {
    await waitForRefresh()
    if (providerExited) return
  }
  if (providerExited) {
    if (!providerGroupExists()) return true
    if (interrupted && !ownsSurvivingHelper(exitedAt)) return false
    // A surviving helper keeps its leader's PGID reserved, but cannot occupy the leader's PID.
    try { process.kill(child.pid, 0); return false } catch (error) { if (error.code !== 'ESRCH') return false }
  }
  try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error && error.code !== 'ESRCH') return false }
  return waitForProviderGroupExit(${reapTimeoutMs})
}
const finishWithProviderOutcome = (code, signal) => {
  if (!signal) return process.exit(code ?? 1)
  // Re-raise with the default action; this supervisor's own handler would swallow it.
  process.removeAllListeners(signal)
  process.kill(process.pid, signal)
}
// Every stop is the same: SIGTERM the group, SIGKILL it after its grace (or once asked to reap now), and exit
// only once it is gone. Whoever stops this pid judges the provider by it, so a dead supervisor means a dead group.
const stopProviderGroup = async (receivedSignal) => {
  if (settling) return
  settling = true
  closeOwnerWatch()
  if (ownerShutdownTimer) clearTimeout(ownerShutdownTimer)
  if (spec.claudeRefreshLock) {
    await waitForRefresh()
    if (providerExited) return
    child.stdin.end()
  }
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  // A one-shot's helpers die with it once it has exited; a session's keep the grace to clean up.
  const graceOver = () => sigtermGraceCut || (spec.lifetime === 'one-shot' && providerExited)
  void waitForProviderGroupExit(spec.sigtermGraceMs, graceOver)
    .then((exited) => exited || reapOwnedProviderGroup())
    .then((reaped) => {
      if (reaped === undefined) return
      if (!reaped) return process.exit(1)
      finishWithProviderOutcome(137, receivedSignal)
    })
}
`
}
