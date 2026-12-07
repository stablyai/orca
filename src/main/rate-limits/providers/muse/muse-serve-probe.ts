import { randomBytes } from 'node:crypto'
import { spawnProcess } from '@orca/process-host'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isRecord, parseMuseServeUsage } from './muse-usage-response'
import { selectLowestCostMuseSubscriptionModel } from './muse-probe-model-selection'

// Minimal prompt + disabled reasoning effort keep each recovery probe low-cost.
export const MUSE_PROBE_PROMPT = 'Reply only OK'
export const MUSE_PROBE_TIMEOUT_MS = 60_000
const MUSE_POST_TURN_USAGE_WAIT_MS = 1_500

type JsonRpcMessage = Record<string, unknown>

export type MuseProbeChild = {
  stdin: { write(data: string): unknown; end(): unknown }
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown }
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  kill(signal?: NodeJS.Signals): unknown
}

function probeFailure(
  status: 'unavailable' | 'error',
  failureKind: UsageRateLimitFailureKind,
  error: string,
  now: number
): ProviderRateLimits {
  return {
    provider: 'muse',
    session: null,
    weekly: null,
    updatedAt: now,
    error,
    status,
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      probeMode: 'active-probe',
      failureKind
    }
  }
}

function uuidV7(nowMs: number): string {
  const bytes = randomBytes(16)
  const ms = BigInt(Math.max(0, Math.trunc(nowMs)))
  for (let i = 0; i < 6; i += 1) {
    bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn)
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Runs one ephemeral MSP turn over `muse serve --no-session-log` to refresh subscription quota. */
export function readMuseUsageViaServe(options: {
  child: MuseProbeChild
  workspaceRoot: string
  signal?: AbortSignal
  timeoutMs?: number
  postTurnWaitMs?: number
  now?: () => number
}): Promise<ProviderRateLimits> {
  const { child, workspaceRoot, signal } = options
  const now = options.now ?? Date.now
  return new Promise((resolve) => {
    let settled = false
    let buffer = ''
    let nextId = 1
    let usage: ProviderRateLimits | null = null
    const pending = new Map<number, (message: JsonRpcMessage) => void>()
    let onTurnCompleted: ((params: unknown) => void) | null = null

    const finish = (value: ProviderRateLimits): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try {
        child.stdin.end()
      } catch {
        // stdin may already be closed
      }
      child.kill('SIGTERM')
      resolve(value)
    }

    const onAbort = (): void =>
      finish(probeFailure('error', 'usage-unavailable', 'Muse quota probe was cancelled.', now()))
    const timer = setTimeout(
      () =>
        finish(
          probeFailure('error', 'server', 'Muse quota probe did not report usage in time.', now())
        ),
      options.timeoutMs ?? MUSE_PROBE_TIMEOUT_MS
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }

    const send = (message: Record<string, unknown>): void => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    }
    const request = (method: string, params: unknown): Promise<JsonRpcMessage> => {
      const id = nextId++
      return new Promise((resolveRequest) => {
        pending.set(id, resolveRequest)
        send({ id, method, params })
      })
    }

    const handle = (message: JsonRpcMessage): void => {
      if (typeof message.id === 'number' && pending.has(message.id)) {
        const resolveRequest = pending.get(message.id)
        pending.delete(message.id)
        resolveRequest?.(message)
        return
      }
      if (message.method === 'usage/changed') {
        usage = parseMuseServeUsage(message.params, now()) ?? usage
      } else if (message.method === 'turn/completed') {
        onTurnCompleted?.(message.params)
      }
    }

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        if (!line) {
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          continue
        }
        if (isRecord(parsed)) {
          handle(parsed)
        }
      }
    })

    child.on('error', (error) =>
      finish(
        probeFailure(
          'unavailable',
          'cli-unavailable',
          `Could not start Muse: ${error.message}`,
          now()
        )
      )
    )
    child.on('close', () =>
      finish(
        probeFailure('error', 'server', 'Muse exited before reporting refreshed usage.', now())
      )
    )

    const expectOk = (message: JsonRpcMessage, step: string): JsonRpcMessage => {
      if (message.error !== undefined) {
        const detail = isRecord(message.error) ? message.error.message : undefined
        throw new Error(`${step}: ${typeof detail === 'string' ? detail : 'failed'}`)
      }
      return message
    }

    void (async () => {
      try {
        const initResponse = expectOk(
          await request('initialize', {
            clientInfo: { name: 'orca_quota_probe', version: '1' }
          }),
          'initialize'
        )
        send({ method: 'initialized' })

        let selectedModel = isRecord(initResponse.result)
          ? selectLowestCostMuseSubscriptionModel(initResponse.result.models)
          : null
        if (!selectedModel) {
          const modelList = await request('models/list', {})
          if (modelList.error === undefined && isRecord(modelList.result)) {
            selectedModel = selectLowestCostMuseSubscriptionModel(modelList.result.models)
          }
        }

        const started = expectOk(
          await request('session/start', {
            commandId: uuidV7(now()),
            workspaceRoot,
            ...(selectedModel ? { model: selectedModel } : {})
          }),
          'session/start'
        )
        const session =
          isRecord(started.result) && isRecord(started.result.session)
            ? started.result.session
            : null
        const sessionId = session?.sessionId
        if (typeof sessionId !== 'string') {
          throw new Error('session/start returned no session id')
        }

        const turnDone = new Promise<unknown>((resolveTurn) => {
          onTurnCompleted = resolveTurn
        })
        expectOk(
          await request('turn/start', {
            commandId: uuidV7(now()),
            sessionId,
            ...(selectedModel ? { model: selectedModel } : {}),
            reasoningEffort: 'none',
            input: [{ type: 'text', text: MUSE_PROBE_PROMPT }]
          }),
          'turn/start'
        )

        const completed = await turnDone
        const terminal = isRecord(completed) ? completed.terminal : undefined
        if (terminal !== 'completed') {
          finish(
            probeFailure(
              'error',
              'server',
              'Muse quota probe request failed — run `muse login` if your session expired.',
              now()
            )
          )
          return
        }

        if (!usage) {
          const waitMs = options.postTurnWaitMs ?? MUSE_POST_TURN_USAGE_WAIT_MS
          if (waitMs > 0) {
            await new Promise((r) => setTimeout(r, waitMs))
          }
        }
        if (!usage) {
          const read = expectOk(await request('usage/read', {}), 'usage/read')
          usage = isRecord(read.result) ? parseMuseServeUsage(read.result.usage, now()) : null
        }

        finish(
          usage ??
            probeFailure(
              'unavailable',
              'usage-unavailable',
              'Muse quota probe completed without reporting subscription allowance.',
              now()
            )
        )
      } catch (error) {
        finish(
          probeFailure(
            'error',
            'parse',
            error instanceof Error ? error.message : String(error),
            now()
          )
        )
      }
    })()
  })
}

export async function runMuseServeQuotaProbe(options: {
  program: string
  cwd: string
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
  timeoutMs?: number
  now?: () => number
}): Promise<ProviderRateLimits> {
  // Never pass project files, Contributor Mode, or API-billing flags; keep probe out of session history.
  const child = spawnProcess({
    program: options.program,
    args: ['serve', '--no-session-log'],
    stdio: ['pipe', 'pipe', 'ignore'],
    cwd: options.cwd,
    env: options.env
  })
  if (!child.stdin || !child.stdout) {
    child.kill('SIGTERM')
    return probeFailure(
      'error',
      'cli-unavailable',
      'Muse quota probe could not attach stdio pipes.',
      (options.now ?? Date.now)()
    )
  }
  const probeChild: MuseProbeChild = {
    stdin: child.stdin,
    stdout: child.stdout,
    on: child.on.bind(child),
    kill: child.kill.bind(child)
  }
  return readMuseUsageViaServe({
    child: probeChild,
    workspaceRoot: options.cwd,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    now: options.now
  })
}
