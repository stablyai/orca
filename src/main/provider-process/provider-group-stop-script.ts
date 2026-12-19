import {
  CLAUDE_REFRESH_POLL_MS,
  CLAUDE_REFRESH_STALE_MS,
  CLAUDE_REFRESH_WAIT_MS
} from '../claude-accounts/runtime-auth/claude-refresh-lock'

/** The standalone supervisor must also protect a refresh when the owner is already gone. */
export function providerGroupStopScript(reapTimeoutMs: number): string {
  return `
let refreshBudget = ${CLAUDE_REFRESH_WAIT_MS}
let refreshPending, cancelRefresh
const waitForRefresh = () => {
  if (refreshPending) return refreshPending
  if (providerExited || refreshBudget <= 0) return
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
const reapOwnedProviderGroup = async () => {
  if (!child.pid) return false
  if (providerExited && cancelRefresh) {
    // A leaderless group observed after the wait may already belong to another launch.
    cancelRefresh()
    return !providerGroupExists()
  }
  if (!providerExited && spec.claudeRefreshLock) {
    await waitForRefresh()
    if (providerExited) return
  }
  if (providerExited) {
    if (!providerGroupExists()) return true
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
