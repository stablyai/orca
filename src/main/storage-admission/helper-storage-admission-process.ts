import { spawnProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import type { StorageAdmissionAdapterResult } from './storage-admission-contract'

const POSIX_KILL_WAIT_MS = 500
const POSIX_KILL_POLL_MS = 15
const WINDOWS_TASKKILL_TIMEOUT_MS = 500

function isProcessAlive(pid: number, group: boolean): boolean {
  try {
    process.kill(group ? -pid : pid, 0)
    return true
  } catch {
    return false
  }
}

function killPosixTarget(pid: number, group: boolean): boolean {
  try {
    process.kill(group ? -pid : pid, 'SIGKILL')
    return true
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH')
  }
}

async function waitForPosixExit(pid: number): Promise<boolean> {
  const deadline = performance.now() + POSIX_KILL_WAIT_MS
  while (performance.now() < deadline) {
    const groupAlive = isProcessAlive(pid, true)
    const leaderAlive = isProcessAlive(pid, false)
    if (!groupAlive && !leaderAlive) {
      return true
    }
    // Re-signal while live: a descendant spawned as the leader died can enter the pgid after the first SIGKILL.
    if (groupAlive) {
      killPosixTarget(pid, true)
    } else {
      killPosixTarget(pid, false)
    }
    await new Promise((resolve) => {
      const t = setTimeout(resolve, POSIX_KILL_POLL_MS)
      t.unref()
    })
  }
  return !isProcessAlive(pid, true) && !isProcessAlive(pid, false)
}

function terminateWindowsTree(pid: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const fallbackKill = (): boolean => {
      try {
        process.kill(pid, 'SIGKILL')
        return true
      } catch (error) {
        return Boolean(
          error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH'
        )
      }
    }
    const done = (ok: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      resolve(ok ? true : fallbackKill())
    }
    try {
      const killer = spawnProcess({
        program: windowsSystem32Binary('taskkill.exe'),
        args: ['/pid', String(pid), '/T', '/F'],
        stdio: 'ignore'
      })
      timer = setTimeout(() => {
        try {
          killer.kill('SIGKILL')
        } catch {}
        done(false)
      }, WINDOWS_TASKKILL_TIMEOUT_MS)
      timer.unref()
      killer.once('error', () => done(false))
      killer.once('close', (code) => done(code === 0))
    } catch {
      done(false)
    }
  })
}

export async function terminateStorageAdmissionHelperGroup(
  pid: number | undefined
): Promise<boolean> {
  if (!pid || !Number.isSafeInteger(pid) || pid <= 1) {
    return true
  }
  if (process.platform === 'win32') {
    return terminateWindowsTree(pid)
  }
  const groupKilled = killPosixTarget(pid, true)
  const leaderKilled = groupKilled ? true : killPosixTarget(pid, false)
  return leaderKilled ? waitForPosixExit(pid) : false
}

export function parseHelperExitResult(
  code: number | null,
  exitSignal: NodeJS.Signals | null,
  stdoutChunks: readonly Buffer[]
): StorageAdmissionAdapterResult {
  if (exitSignal !== null) {
    return {
      status: 'denied',
      code: 'helper_signal',
      safeReason: 'helper_terminated_by_signal',
      terminal: true
    }
  }
  if (code === 64) {
    return {
      status: 'denied',
      code: 'usage_error',
      safeReason: 'helper_usage_error_exit_64',
      terminal: true
    }
  }
  if (code === 75) {
    // Never copy raw helper stderr into refusal reasons or production logs.
    return {
      status: 'denied',
      code: 'refused',
      safeReason: 'helper_refused_exit_75',
      terminal: true
    }
  }
  if (code !== 0) {
    return {
      status: 'denied',
      code: 'helper_failed',
      safeReason: 'helper_exited_nonzero',
      terminal: true
    }
  }
  const rawStdout = Buffer.concat(stdoutChunks).toString('utf8').trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(rawStdout)
  } catch {
    return {
      status: 'denied',
      code: 'malformed_response',
      safeReason: 'Storage admission helper returned invalid JSON',
      terminal: true
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      status: 'denied',
      code: 'malformed_response',
      safeReason: 'Storage admission helper JSON must be an object',
      terminal: true
    }
  }
  return {
    status: 'admitted',
    canonicalRoots: parsed
  }
}
