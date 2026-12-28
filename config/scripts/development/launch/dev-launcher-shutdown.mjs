import { spawn } from 'node:child_process'

export const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

export function signalExitCode(signal) {
  if (signal === 'SIGHUP') {
    return 129
  }
  if (signal === 'SIGINT') {
    return 130
  }
  if (signal === 'SIGTERM') {
    return 143
  }
  return 1
}

export function terminateProcessTree(
  pid,
  signal,
  { platform = process.platform, kill = process.kill, spawnImpl = spawn } = {}
) {
  if (!pid) {
    return
  }

  if (platform === 'win32') {
    const taskkill = spawnImpl('taskkill', ['/pid', String(pid), '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true
    })
    taskkill.unref()
    return
  }

  try {
    kill(-pid, signal)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null
    if (code !== 'ESRCH') {
      throw error
    }
  }
}

export function attachDevLauncherShutdown({
  child,
  getAuxChild = () => null,
  forceKillAfterMs = 5000,
  platform = process.platform,
  kill = process.kill,
  spawnImpl = spawn,
  proc = process,
  exit = (code) => proc.exit(code)
}) {
  let isShuttingDown = false
  let shutdownSignal = null
  let forcedKillTimer = null

  const terminateChild = (signal) =>
    terminateProcessTree(child.pid, signal, { platform, kill, spawnImpl })

  const beginShutdown = (signal) => {
    if (isShuttingDown) {
      return
    }
    isShuttingDown = true
    shutdownSignal = signal

    getAuxChild()?.kill()
    terminateChild(signal)
    forcedKillTimer = setTimeout(() => {
      terminateChild('SIGKILL')
    }, forceKillAfterMs)
    forcedKillTimer.unref?.()
  }

  const handlers = SHUTDOWN_SIGNALS.map((signal) => {
    const handler = () => beginShutdown(signal)
    proc.on(signal, handler)
    return [signal, handler]
  })

  const detach = () => {
    if (forcedKillTimer) {
      clearTimeout(forcedKillTimer)
      forcedKillTimer = null
    }
    for (const [signal, handler] of handlers) {
      proc.off(signal, handler)
    }
  }

  child.on('error', (error) => {
    detach()
    console.error(error)
    exit(1)
  })

  child.on('exit', (code, signal) => {
    detach()
    // A half-written out/web or surviving process-group helper must not outlive the dev session.
    getAuxChild()?.kill()
    terminateChild('SIGTERM')

    if (isShuttingDown) {
      exit(signalExitCode(signal ?? shutdownSignal ?? 'SIGINT'))
      return
    }

    if (signal) {
      exit(signalExitCode(signal))
      return
    }

    exit(code ?? 1)
  })

  return {
    isShuttingDown: () => isShuttingDown,
    beginShutdown,
    detach
  }
}
