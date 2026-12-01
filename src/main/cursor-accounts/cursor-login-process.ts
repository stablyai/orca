import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'

const LOGIN_URL = /https:\/\/[^\s"'<>]+/g
const SIGN_IN_DID_NOT_FINISH = 'Cursor sign-in did not finish.'

type LoginStream = {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
}

type LoginChild = {
  stdout: LoginStream | null
  stderr: LoginStream | null
  kill: (signal?: NodeJS.Signals) => boolean
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
}

let cancelActiveLogin: (() => void) | null = null

/** Ends the sign-in that is still waiting. Closing the system browser does not. */
export function cancelCursorAgentLogin(): void {
  cancelActiveLogin?.()
}

/** Browser login for one more Cursor account. stdout is not logged; it can carry the sign-in URL. */
export async function runCursorAgentLogin(options: {
  openUrl: (url: string) => Promise<void>
  command?: string
  timeoutMs?: number
  spawn?: (command: string) => LoginChild
}): Promise<void> {
  const command = options.command ?? 'cursor-agent'
  const timeoutMs = options.timeoutMs ?? 5 * 60_000
  const spawn = options.spawn ?? ((program: string) => spawnLogin(program))
  await new Promise<void>((resolve, reject) => {
    let child: LoginChild
    try {
      child = spawn(command)
    } catch {
      reject(new Error(SIGN_IN_DID_NOT_FINISH))
      return
    }
    const seen = new Set<string>()
    let settled = false
    let forceKill: ReturnType<typeof setTimeout> | null = null
    const finish = (error?: Error): void => {
      if (settled) {
        return
      }
      settled = true
      if (cancelActiveLogin === cancel) {
        cancelActiveLogin = null
      }
      clearTimeout(timer)
      if (forceKill) {
        clearTimeout(forceKill)
      }
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const cancel = (): void => {
      forceKill ??= setTimeout(() => {
        child.kill('SIGKILL')
        finish(new Error(SIGN_IN_DID_NOT_FINISH))
      }, 2_000)
      child.kill()
    }
    cancelActiveLogin = cancel
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error(SIGN_IN_DID_NOT_FINISH))
    }, timeoutMs)
    const openUrls = (chunk: Buffer): void => {
      for (const url of chunk.toString('utf8').match(LOGIN_URL) ?? []) {
        if (seen.has(url)) {
          continue
        }
        seen.add(url)
        void options.openUrl(url).catch(() => undefined)
      }
    }
    child.stdout?.on('data', openUrls)
    child.stderr?.on('data', openUrls)
    child.on('error', () => finish(new Error(SIGN_IN_DID_NOT_FINISH)))
    child.on('close', (code) => {
      finish(code === 0 ? undefined : new Error(SIGN_IN_DID_NOT_FINISH))
    })
  })
}

function spawnLogin(command: string): ChildProcess {
  return spawnProcess({
    program: command,
    args: ['login'],
    stdio: ['ignore', 'pipe', 'pipe']
  })
}
