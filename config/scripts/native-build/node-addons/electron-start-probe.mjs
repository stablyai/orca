import { spawnSync } from 'node:child_process'
import { platform as osPlatform } from 'node:os'

const cachedFailures = new Map()

/** Headless Linux hosts without GTK/ATK cannot start Electron even under ELECTRON_RUN_AS_NODE=1 (#31588). */
export function getElectronStartFailure(electronExecutable, electronUsable) {
  if (!electronUsable) {
    return 'Electron package binary is unavailable.'
  }
  if (osPlatform() !== 'linux') {
    return null
  }
  if (cachedFailures.has(electronExecutable)) {
    return cachedFailures.get(electronExecutable)
  }
  const probe = spawnSync(electronExecutable, ['-e', 'process.exit(0)'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 15_000
  })
  const failure =
    probe.status === 0
      ? null
      : (
          probe.stderr ||
          probe.stdout ||
          probe.error?.message ||
          `Electron exited with status ${probe.status}`
        ).trim()
  cachedFailures.set(electronExecutable, failure)
  return failure
}

/** Pick Electron when it can start, or fall back to Node for N-API shared modules on headless Linux. */
export function resolveNativeProbeExecutable(
  electronExecutable,
  electronUsable,
  { allowNodeFallback = false, label = 'N-API module(s)' } = {}
) {
  const failure = getElectronStartFailure(electronExecutable, electronUsable)
  if (failure === null) {
    return { executable: electronExecutable, failure: null }
  }
  if (
    allowNodeFallback &&
    (!electronUsable || /error while loading shared libraries:/i.test(failure))
  ) {
    if (electronUsable) {
      console.warn(`[rebuild] Electron cannot start (${failure}); probing ${label} with Node.`)
    }
    return { executable: process.execPath, failure: null }
  }
  return { executable: null, failure }
}

export function runNativeProbeScript(probeExecutable, probeSource, cwd) {
  const result = spawnSync(probeExecutable, ['-e', probeSource], {
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const errorText =
    result.error instanceof Error ? result.error.message : String(result.error ?? '')
  return {
    ok: result.status === 0,
    status: result.status,
    stderr: [result.stderr, result.stdout, result.error ? errorText : ''].filter(Boolean).join('\n')
  }
}

export function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

export function isWindowsNativeLockError(error) {
  if (process.platform !== 'win32') {
    return false
  }
  const text = [error?.message, error?.stack, error?.stdout, error?.stderr]
    .filter(Boolean)
    .join('\n')
  return /(?:EPERM|operation not permitted)[\s\S]*(?:unlink|\.node|conpty\.node|pty\.node)/i.test(
    text
  )
}
