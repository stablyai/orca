import { spawn } from 'node:child_process'
import { signalProcess, trackProcessTree } from './dev-process-tree.mjs'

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

  signalProcess(-pid, signal, kill)
}

export function attachDevLauncherShutdown({
  child,
  getAuxChild = () => null,
  forceKillAfterMs = 5000,
  // A wrapper such as pnpm shares our process group and forwards SIGTERM itself.
  ownsProcessGroup = true,
  proc = process,
  exit = (code) => proc.exit(code)
}) {
  const tree = process.platform === 'win32' ? null : trackProcessTree(child.pid)
  let shutdownSignal = null
  let drained = null

  const stopTree = (signal) => {
    // Snapshot before signalling: once a parent dies, its detached children can't be traced.
    tree?.refresh()
    if (tree && !ownsProcessGroup) {
      child.kill('SIGTERM')
    } else {
      terminateProcessTree(child.pid, signal)
    }
    drained ??= tree?.drain(forceKillAfterMs)
  }

  const beginShutdown = (signal) => {
    if (shutdownSignal) {
      return
    }
    shutdownSignal = signal
    getAuxChild()?.kill()
    stopTree(signal)
  }

  const handlers = SHUTDOWN_SIGNALS.map((signal) => {
    const handler = () => beginShutdown(signal)
    proc.on(signal, handler)
    return [signal, handler]
  })

  const detach = () => {
    for (const [signal, handler] of handlers) {
      proc.off(signal, handler)
    }
  }

  child.on('error', (error) => {
    detach()
    console.error(error)
    exit(1)
  })

  child.on('exit', async (code, signal) => {
    // A half-written out/web or surviving process-group helper must not outlive the dev session.
    getAuxChild()?.kill()
    if (!shutdownSignal) {
      stopTree('SIGTERM')
    }
    // The leader often exits before Electron does; stay until the whole tree is gone.
    await drained
    detach()

    if (shutdownSignal) {
      exit(signalExitCode(shutdownSignal))
      return
    }
    exit(signal ? signalExitCode(signal) : (code ?? 1))
  })

  return {
    isShuttingDown: () => shutdownSignal !== null,
    beginShutdown,
    detach
  }
}
