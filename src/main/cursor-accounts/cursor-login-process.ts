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

/** A URL is complete once a delimiter follows it. A match at the end of the buffer may still be growing. */
export function completeLoginUrls(buffer: string): { urls: string[]; rest: string } {
  const urls: string[] = []
  const pattern = new RegExp(LOGIN_URL.source, 'g')
  let match: RegExpExecArray | null
  let restAt = 0
  while ((match = pattern.exec(buffer))) {
    const end = match.index + match[0].length
    if (end === buffer.length) {
      return { urls, rest: buffer.slice(match.index) }
    }
    urls.push(match[0])
    restAt = end
  }
  const rest = buffer.slice(restAt)
  return { urls, rest: rest.length > 2048 ? rest.slice(-2048) : rest }
}

/** Browser login for one more Cursor account. stdout is not logged; it can carry the sign-in URL. */
export async function runCursorAgentLogin(options: {
  openUrl: (url: string) => Promise<void>
  command?: string
  timeoutMs?: number
  killAfterMs?: number
  spawn?: (command: string) => LoginChild
}): Promise<void> {
  const command = options.command ?? 'cursor-agent'
  const timeoutMs = options.timeoutMs ?? 5 * 60_000
  const killAfterMs = options.killAfterMs ?? 2_000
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
    const buffers = { stdout: '', stderr: '' }
    let settled = false
    let cancelled = false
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
    const open = (url: string): void => {
      if (cancelled || settled || seen.has(url)) {
        return
      }
      seen.add(url)
      void options.openUrl(url).then(
        () => undefined,
        () => cancel()
      )
    }
    const take = (which: 'stdout' | 'stderr', chunk: string, ended: boolean): void => {
      if (cancelled || settled) {
        return
      }
      const source = ended ? `${buffers[which]}${chunk}\n` : `${buffers[which]}${chunk}`
      const taken = completeLoginUrls(source)
      buffers[which] = ended ? '' : taken.rest
      for (const url of taken.urls) {
        open(url)
      }
    }
    const cancel = (): void => {
      cancelled = true
      forceKill ??= setTimeout(() => {
        child.kill('SIGKILL')
        finish(new Error(SIGN_IN_DID_NOT_FINISH))
      }, killAfterMs)
      child.kill()
    }
    cancelActiveLogin = cancel
    const timer = setTimeout(() => {
      cancel()
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => take('stdout', chunk.toString('utf8'), false))
    child.stderr?.on('data', (chunk) => take('stderr', chunk.toString('utf8'), false))
    child.on('error', () => finish(new Error(SIGN_IN_DID_NOT_FINISH)))
    child.on('close', (code) => {
      if (!cancelled) {
        take('stdout', '', true)
        take('stderr', '', true)
      }
      finish(code === 0 && !cancelled ? undefined : new Error(SIGN_IN_DID_NOT_FINISH))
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
