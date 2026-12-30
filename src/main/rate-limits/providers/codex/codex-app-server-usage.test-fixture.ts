import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type FakeCodexRpcHandler = (
  request: { id?: number; method: string; params?: unknown },
  emitStdout: (line: string) => void,
  emitClose: (code: number | null, signal: NodeJS.Signals | null) => void
) => void

export function createCodexTestHomeTracker(prefix: string): {
  homeWithAuth: (contents: string) => string
  cleanup: () => void
} {
  const homes: string[] = []
  return {
    homeWithAuth: (contents: string) => {
      const home = mkdtempSync(join(tmpdir(), prefix))
      homes.push(home)
      writeFileSync(join(home, 'auth.json'), contents)
      return home
    },
    cleanup: () => {
      for (const home of homes) {
        rmSync(home, { recursive: true, force: true })
      }
      homes.length = 0
    }
  }
}

export function chatgptAuth(expSeconds: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')
  return JSON.stringify({
    tokens: { access_token: `e30.${payload}.sig`, account_id: 'acct' }
  })
}

function parseRpcRequest(line: string): { id?: number; method: string; params?: unknown } {
  const parsed: unknown = JSON.parse(line)
  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('Expected JSON-RPC request object')
  }
  const id = 'id' in parsed && typeof parsed.id === 'number' ? parsed.id : undefined
  const method = 'method' in parsed && typeof parsed.method === 'string' ? parsed.method : ''
  const params = 'params' in parsed ? parsed.params : undefined
  return {
    ...(id !== undefined ? { id } : {}),
    method,
    params
  }
}

export function createFakeAppServerChild(handler: FakeCodexRpcHandler) {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  let exitCode: number | null = null
  const emitStdout = (line: string) => stdout.emit('data', Buffer.from(`${line}\n`))
  const emitClose = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exitCode !== null) {
      return
    }
    exitCode = code
    child.emit('close', code, signal)
  }
  const scheduleGracefulClose = () => {
    if (exitCode === null) {
      queueMicrotask(() => emitClose(0, null))
    }
  }
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    get exitCode() {
      return exitCode
    },
    kill: () => {
      scheduleGracefulClose()
      return true
    },
    stdin: Object.assign(new EventEmitter(), {
      // Windows termination closes stdin EOF without sending SIGTERM.
      end: scheduleGracefulClose,
      write: (data: string) => {
        for (const line of data.split('\n')) {
          if (!line.trim()) {
            continue
          }
          const message = parseRpcRequest(line)
          queueMicrotask(() => handler(message, emitStdout, emitClose))
        }
        return true
      }
    })
  })
  return child
}

export const CODEX_PROXY_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy'
] as const

export function usageRpcChild(usedPercent: number) {
  return createFakeAppServerChild((request, emitStdout) => {
    if (request.method === 'initialize') {
      emitStdout(JSON.stringify({ id: request.id, result: {} }))
    } else if (request.method === 'account/rateLimits/read') {
      emitStdout(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            rateLimits: { planType: 'plus', primary: { usedPercent, windowDurationMins: 300 } },
            rateLimitResetCredits: { availableCount: 0 }
          }
        })
      )
    }
  })
}

export function failingUsageRpcChild(message: string, code = -32603) {
  return createFakeAppServerChild((request, emitStdout) => {
    if (request.method === 'initialize') {
      emitStdout(JSON.stringify({ id: request.id, result: {} }))
    } else if (request.method === 'account/rateLimits/read') {
      emitStdout(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          error: { code, message }
        })
      )
    }
  })
}
