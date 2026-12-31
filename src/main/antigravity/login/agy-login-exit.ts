import { withSignInReason } from '../../telemetry/sign-in-failure'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

export function waitForAgyLoginExit(child: ChildProcessWithoutNullStreams, signal: AbortSignal) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    let failed = false
    const terminate = (kind: NodeJS.Signals) => {
      try {
        child.kill(kind)
      } catch {
        failed = true
      }
    }
    const stop = () => {
      if (!timer) {
        timer = setTimeout(() => terminate('SIGKILL'), 3000)
        terminate('SIGTERM')
      }
    }
    child.on('error', (error) => {
      if (child.pid === undefined) {
        const failure = new Error('Could not start Antigravity sign-in.')
        const missing = 'code' in error && error.code === 'ENOENT'
        reject(withSignInReason(failure, missing ? 'cli_missing' : 'cli_unrunnable'))
      } else {
        failed = true
        stop()
      }
    })
    child.once('close', (code, exitSignal) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (failed) {
        reject(new Error('Antigravity sign-in was interrupted.'))
      } else {
        resolve({ code, signal: exitSignal })
      }
    })
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) {
      stop()
    }
  })
}
