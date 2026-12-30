import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { join } from 'node:path'
import {
  GEMINI_APP_WINDOWS_HELPER_BINARY
} from './gemini-app-agent-definition'
import {
  GeminiAppHelperError,
  type GeminiAppHelperClient,
  type GeminiAppHelperErrorCode,
  type GeminiAppSurfaceProbe,
  type GeminiAppWindow
} from './gemini-app-protocol'

type PendingRequest = {
  resolve: (response: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
  signal?: AbortSignal
  abort?: () => void
}

function helperPath(): string {
  if (process.platform !== 'win32') {
    throw new GeminiAppHelperError(
      'helper_missing',
      'Gemini App Windows UI Automation is available only on Windows.'
    )
  }
  const resourcesPath =
    'resourcesPath' in process && typeof process.resourcesPath === 'string'
      ? process.resourcesPath
      : null
  const candidates = [
    ...(resourcesPath ? [join(resourcesPath, 'bin', GEMINI_APP_WINDOWS_HELPER_BINARY)] : []),
    join(app.getAppPath(), 'native', 'gemini-app-windows', '.build', GEMINI_APP_WINDOWS_HELPER_BINARY)
  ]
  const executable = candidates.find(existsSync)
  if (!executable) {
    throw new GeminiAppHelperError(
      'helper_missing',
      'Gemini App Windows UI Automation helper is missing. Build the Windows helper and restart Orca.'
    )
  }
  return executable
}

function helperEnvironment(spawnToken?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const values = new Map(
    Object.entries(process.env).map(([key, value]) => [key.toLowerCase(), value])
  )
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP']) {
    const value = values.get(key.toLowerCase())
    if (value) env[key] = value
  }
  if (spawnToken) env.ORCA_AGENT_SESSION_SPAWN_TOKEN = spawnToken
  return env
}

export class GeminiAppWindowsHelperClient implements GeminiAppHelperClient {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pending = new Map<string, PendingRequest>()
  private outputBuffer = ''
  private closed = false
  readonly pid: number
  private readonly closedPromise: Promise<number | null>
  private resolveClosed!: (code: number | null) => void

  constructor(executable = helperPath(), spawnToken?: string) {
    this.child = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: helperEnvironment(spawnToken)
    })
    this.pid = this.child.pid ?? 0
    this.closedPromise = new Promise((resolve) => {
      this.resolveClosed = resolve
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
    this.child.stderr.on('data', () => undefined)
    this.child.on('error', (error) => {
      this.failAll(
        new GeminiAppHelperError('helper_process', `Gemini App helper could not run: ${error.message}`)
      )
    })
    this.child.on('close', (code) => {
      this.closed = true
      this.resolveClosed(code)
      this.failAll(
        new GeminiAppHelperError(
          'helper_process',
          'Gemini App helper exited before completing the request.'
        )
      )
    })
  }

  get isRunning(): boolean {
    return !this.closed && this.child.exitCode === null
  }

  find(input: { signal?: AbortSignal } = {}): Promise<GeminiAppWindow> {
    return this.request('find', {}, input.signal).then((response) => {
      if (typeof response.pid !== 'number' || typeof response.hwnd !== 'number') {
        throw new GeminiAppHelperError('tree_drift', 'Gemini App helper returned an invalid window identity.')
      }
      return { pid: response.pid, hwnd: response.hwnd }
    })
  }

  verify(input: { sessionId: string; signal?: AbortSignal }): Promise<GeminiAppSurfaceProbe> {
    return this.request('verify', { sessionId: input.sessionId }, input.signal).then((response) => {
      if (
        typeof response.conversation !== 'string' ||
        typeof response.composerText !== 'string' ||
        typeof response.busy !== 'boolean' ||
        typeof response.approvalPending !== 'boolean' ||
        typeof response.loggedOut !== 'boolean' ||
        typeof response.accountFingerprint !== 'string'
      ) {
        throw new GeminiAppHelperError('tree_drift', 'Gemini App helper returned an invalid surface check.')
      }
      return {
        conversation: response.conversation,
        composerText: response.composerText,
        busy: response.busy,
        approvalPending: response.approvalPending,
        loggedOut: response.loggedOut,
        accountFingerprint: response.accountFingerprint
      }
    })
  }

  async insert(input: {
    sessionId: string
    conversation: string
    tag: string
    text: string
    signal?: AbortSignal
  }): Promise<void> {
    await this.request(
      'insert',
      {
        sessionId: input.sessionId,
        conversation: input.conversation,
        tag: input.tag,
        text: input.text
      },
      input.signal
    )
  }

  async send(input: {
    sessionId: string
    conversation: string
    tag: string
    signal?: AbortSignal
  }): Promise<void> {
    await this.request(
      'send',
      {
        sessionId: input.sessionId,
        conversation: input.conversation,
        tag: input.tag
      },
      input.signal
    )
  }

  async wait(input: {
    sessionId: string
    conversation: string
    tag: string
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<void> {
    const timeoutMs = input.timeoutMs ?? 30 * 60 * 1000
    await this.request(
      'wait',
      {
        sessionId: input.sessionId,
        conversation: input.conversation,
        tag: input.tag,
        timeoutMs
      },
      input.signal,
      timeoutMs + 10_000
    )
  }

  read(input: {
    sessionId: string
    conversation: string
    tag: string
    signal?: AbortSignal
  }): Promise<{ segments: readonly string[] }> {
    return this.request(
      'read',
      {
        sessionId: input.sessionId,
        conversation: input.conversation,
        tag: input.tag
      },
      input.signal
    ).then((response) => {
      if (!Array.isArray(response.segments) || !response.segments.every((segment) => typeof segment === 'string')) {
        throw new GeminiAppHelperError('tree_drift', 'Gemini App helper returned invalid assistant text.')
      }
      return { segments: response.segments as string[] }
    })
  }

  async close(): Promise<boolean> {
    if (this.closed) return this.child.exitCode === 0
    this.child.stdin.end()
    const timer = setTimeout(() => this.child.kill(), 2_000)
    const code = await this.closedPromise
    clearTimeout(timer)
    return code === 0
  }

  private request(
    operation: string,
    fields: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 15_000
  ): Promise<Record<string, unknown>> {
    if (!this.isRunning) {
      return Promise.reject(
        new GeminiAppHelperError('helper_process', 'Gemini App helper is not running.')
      )
    }
    if (signal?.aborted) {
      return Promise.reject(new GeminiAppHelperError('cancelled', 'Gemini App request was cancelled.'))
    }

    const requestId = randomUUID()
    const line = `${JSON.stringify({ requestId, op: operation, ...fields })}\n`
    return new Promise((resolve, reject) => {
      const pending: PendingRequest = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.removePending(requestId)
          this.child.kill()
          reject(
            new GeminiAppHelperError(
              operation === 'send' ? 'delivery_unconfirmed' : 'timeout',
              `Gemini App helper ${operation} request timed out.`
            )
          )
        }, timeoutMs),
        ...(signal ? { signal } : {})
      }
      if (signal) {
        pending.abort = () => {
          this.removePending(requestId)
          this.child.kill()
          reject(
            new GeminiAppHelperError(
              operation === 'send' ? 'delivery_unconfirmed' : 'cancelled',
              `Gemini App helper ${operation} request was interrupted.`
            )
          )
        }
        signal.addEventListener('abort', pending.abort, { once: true })
      }
      this.pending.set(requestId, pending)
      this.child.stdin.write(line, 'utf8', (error) => {
        if (error) {
          this.removePending(requestId)
          reject(
            new GeminiAppHelperError('helper_process', 'Gemini App helper request could not be written.')
          )
        }
      })
    })
  }

  private receive(chunk: string): void {
    this.outputBuffer += chunk
    if (this.outputBuffer.length > 512 * 1024) {
      this.failAll(new GeminiAppHelperError('tree_drift', 'Gemini App helper response exceeded its size limit.'))
      this.child.kill()
      return
    }
    for (;;) {
      const newline = this.outputBuffer.indexOf('\n')
      if (newline < 0) return
      const line = this.outputBuffer.slice(0, newline).replace(/\r$/, '')
      this.outputBuffer = this.outputBuffer.slice(newline + 1)
      if (!line) continue
      this.receiveLine(line)
    }
  }

  private receiveLine(line: string): void {
    let response: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
      response = parsed as Record<string, unknown>
    } catch {
      this.failAll(new GeminiAppHelperError('tree_drift', 'Gemini App helper returned invalid JSON.'))
      this.child.kill()
      return
    }
    const requestId = response.requestId
    if (typeof requestId !== 'string') {
      this.failAll(new GeminiAppHelperError('tree_drift', 'Gemini App helper response omitted its request id.'))
      this.child.kill()
      return
    }
    const pending = this.pending.get(requestId)
    if (!pending) {
      this.failAll(new GeminiAppHelperError('tree_drift', 'Gemini App helper returned an unknown request id.'))
      this.child.kill()
      return
    }
    this.removePending(requestId)
    if (response.ok === true) {
      pending.resolve(response)
      return
    }
    const code = this.errorCode(response.code)
    const message =
      typeof response.error === 'string' && response.error.trim()
        ? response.error
        : 'Gemini App UI Automation failed without a diagnostic.'
    pending.reject(new GeminiAppHelperError(code, message))
  }

  private errorCode(value: unknown): GeminiAppHelperErrorCode {
    const valid: readonly GeminiAppHelperErrorCode[] = [
      'helper_missing',
      'helper_process',
      'invalid_request',
      'app_not_running',
      'surface_not_prepared',
      'ambiguous_window',
      'logged_out',
      'account_changed',
      'busy',
      'approval_pending',
      'tree_drift',
      'delivery_unconfirmed',
      'framing_error',
      'timeout',
      'cancelled'
    ]
    return typeof value === 'string' && valid.includes(value as GeminiAppHelperErrorCode)
      ? (value as GeminiAppHelperErrorCode)
      : 'tree_drift'
  }

  private removePending(requestId: string): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    clearTimeout(pending.timer)
    if (pending.signal && pending.abort) {
      pending.signal.removeEventListener('abort', pending.abort)
    }
    this.pending.delete(requestId)
  }

  private failAll(error: Error): void {
    for (const [requestId, pending] of this.pending) {
      this.removePending(requestId)
      pending.reject(error)
    }
  }
}

export function createGeminiAppWindowsHelperClient(
  spawnToken: string
): GeminiAppWindowsHelperClient {
  return new GeminiAppWindowsHelperClient(helperPath(), spawnToken)
}
