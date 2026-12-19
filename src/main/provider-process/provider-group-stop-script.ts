import {
  CLAUDE_REFRESH_POLL_MS,
  CLAUDE_REFRESH_STALE_MS,
  CLAUDE_REFRESH_WAIT_MS
} from '../claude-accounts/runtime-auth/claude-refresh-lock'

/** The standalone supervisor must also protect a refresh when the owner is already gone. */
export function providerGroupStopScript(reapTimeoutMs: number): string {
  return `
let refreshBudget = ${CLAUDE_REFRESH_WAIT_MS}
const waitForRefresh = async () => {
  if (refreshBudget <= 0) return
  const start = performance.now()
  const poll = async () => {
    while (!providerExited && performance.now() - start < refreshBudget) {
      const lock = await require('node:fs/promises').stat(spec.claudeRefreshLock)
      if (Date.now() - lock.mtimeMs > ${CLAUDE_REFRESH_STALE_MS}) return
      await new Promise(resolve => setTimeout(resolve, ${CLAUDE_REFRESH_POLL_MS}))
    }
  }
  let timeout
  try {
    await Promise.race([poll(), new Promise(resolve => { timeout = setTimeout(resolve, refreshBudget) })])
  } catch {} finally {
    clearTimeout(timeout)
    refreshBudget -= performance.now() - start
  }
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
  if (!providerExited && spec.claudeRefreshLock) await waitForRefresh()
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
  if (spec.claudeRefreshLock) await waitForRefresh()
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  // A one-shot's helpers die with it once it has exited; a session's keep the grace to clean up.
  const graceOver = () => sigtermGraceCut || (spec.lifetime === 'one-shot' && providerExited)
  void waitForProviderGroupExit(spec.sigtermGraceMs, graceOver)
    .then((exited) => exited || reapOwnedProviderGroup())
    .then((reaped) => {
      if (!reaped) return process.exit(1)
      finishWithProviderOutcome(137, receivedSignal)
    })
}
`
}
