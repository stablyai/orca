import { spawnProcess } from '@orca/process-host'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isRecord, parseMuseServeUsage } from './muse-usage-response'
import { selectLowestCostMuseSubscriptionModel } from './muse-probe-model-selection'
import {
  createMuseMspConnection,
  museProbeFailure,
  uuidV7,
  type JsonRpcMessage,
  type MuseProbeChild
} from './muse-serve-transport'

export type { MuseProbeChild }

// Minimal prompt + disabled reasoning effort keep each recovery probe low-cost.
export const MUSE_PROBE_PROMPT = 'Reply only OK'
export const MUSE_PROBE_TIMEOUT_MS = 60_000
const MUSE_POST_TURN_USAGE_WAIT_MS = 1_500

function expectOk(message: JsonRpcMessage, step: string): JsonRpcMessage {
  if (message.error !== undefined) {
    const detail = isRecord(message.error) ? message.error.message : undefined
    throw new Error(`${step}: ${typeof detail === 'string' ? detail : 'failed'}`)
  }
  return message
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
    let usage: ProviderRateLimits | null = null
    let onTurnCompleted: ((params: unknown) => void) | null = null

    const conn = createMuseMspConnection({
      child,
      signal,
      timeoutMs: options.timeoutMs ?? MUSE_PROBE_TIMEOUT_MS,
      now,
      onNotification: (method, params) => {
        if (method === 'usage/changed') {
          usage = parseMuseServeUsage(params, now()) ?? usage
        } else if (method === 'turn/completed') {
          onTurnCompleted?.(params)
        }
      },
      onSettled: () => {
        onTurnCompleted?.(null)
        onTurnCompleted = null
      },
      resolve
    })

    if (conn.isSettled) {
      return
    }

    void (async () => {
      try {
        expectOk(
          await conn.request('initialize', {
            clientInfo: { name: 'orca_quota_probe', version: '1' }
          }),
          'initialize'
        )
        if (conn.isSettled || !conn.send({ method: 'initialized' })) {
          return
        }

        // MSP 1.4 documents `model/list`; fail closed if discovery fails or yields no subscription model.
        const modelList = expectOk(await conn.request('model/list', {}), 'model/list')
        if (conn.isSettled) {
          return
        }
        const selectedModel = selectLowestCostMuseSubscriptionModel(modelList.result)
        if (!selectedModel) {
          conn.finish(
            museProbeFailure(
              'unavailable',
              'usage-unavailable',
              'Muse quota probe found no eligible low-cost subscription model.',
              now()
            )
          )
          return
        }

        const started = expectOk(
          await conn.request('session/start', {
            commandId: uuidV7(now()),
            workspaceRoot,
            modelId: selectedModel
          }),
          'session/start'
        )
        if (conn.isSettled) {
          return
        }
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
          await conn.request('turn/start', {
            commandId: uuidV7(now()),
            sessionId,
            reasoningEffort: 'none',
            input: [{ type: 'text', text: MUSE_PROBE_PROMPT }]
          }),
          'turn/start'
        )
        if (conn.isSettled) {
          return
        }

        const completed = await turnDone
        if (conn.isSettled) {
          return
        }
        const terminal = isRecord(completed) ? completed.terminal : undefined
        if (terminal !== 'completed') {
          conn.finish(
            museProbeFailure(
              'error',
              'server',
              'Muse quota probe request failed — run `muse login` if your session expired.',
              now()
            )
          )
          return
        }

        if (!usage) {
          await conn.wait(options.postTurnWaitMs ?? MUSE_POST_TURN_USAGE_WAIT_MS)
        }
        if (conn.isSettled) {
          return
        }
        if (!usage) {
          const read = expectOk(await conn.request('usage/read', {}), 'usage/read')
          if (conn.isSettled) {
            return
          }
          usage = isRecord(read.result) ? parseMuseServeUsage(read.result.usage, now()) : null
        }

        conn.finish(
          usage ??
            museProbeFailure(
              'unavailable',
              'usage-unavailable',
              'Muse quota probe completed without reporting subscription allowance.',
              now()
            )
        )
      } catch (error) {
        if (!conn.isSettled) {
          conn.finish(
            museProbeFailure(
              'error',
              'parse',
              error instanceof Error ? error.message : String(error),
              now()
            )
          )
        }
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
    return museProbeFailure(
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
