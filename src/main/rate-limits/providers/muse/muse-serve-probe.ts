import { chmod, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnProcess } from '@orca/process-host'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isMuseQuotaReadingStale } from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import {
  extractAccountHint,
  isRecord,
  newestMuseUsage,
  parseMuseServeUsage
} from './muse-usage-response'
import {
  buildSanitizedMuseProbeEnv,
  MUSE_SERVE_PROBE_ARGS,
  isMuseSubscriptionLogin
} from './muse-probe-environment'
import { selectLowestCostMuseSubscriptionModel } from './muse-probe-model-selection'
import {
  createMuseMspConnection,
  expectMuseResponseOk,
  museProbeFailure,
  type MuseProbeChild
} from './muse-serve-transport'
import { uuidV7 } from './muse-probe-uuid'

export type { MuseProbeChild }
export { buildSanitizedMuseProbeEnv, MUSE_SERVE_PROBE_ARGS } from './muse-probe-environment'

// Minimal prompt + disabled reasoning effort keep each recovery probe low-cost.
export const MUSE_PROBE_PROMPT = 'Reply only OK'
export const MUSE_PROBE_TIMEOUT_MS = 60_000
const MUSE_POST_TURN_USAGE_WAIT_MS = 1_500

/** Runs one ephemeral MSP turn over `muse serve` with default-deny approvals and disabled shell/writes. */
export function readMuseUsageViaServe(options: {
  child: MuseProbeChild
  workspaceRoot: string
  signal?: AbortSignal
  timeoutMs?: number
  postTurnWaitMs?: number
  sigtermGraceMs?: number
  sigkillGraceMs?: number
  now?: () => number
  inactivityThresholdMinutes?: number
  onTurnStarting?: () => void
  onChildExitPending?: (exited: Promise<void>) => void
  onUsageAccount?: (accountHint: string | null) => void
}): Promise<ProviderRateLimits> {
  const { child, workspaceRoot, signal } = options
  const now = options.now ?? Date.now
  return new Promise((resolve) => {
    let usage: ProviderRateLimits | null = null
    let onTurnCompleted: ((params: unknown) => void) | null = null
    const recordUsage = (value: unknown): void => {
      const next = parseMuseServeUsage(value, now())
      const selected = newestMuseUsage(usage, next)
      if (next && selected === next) {
        options.onUsageAccount?.(isRecord(value) ? extractAccountHint(value) : null)
      }
      usage = selected
    }

    const conn = createMuseMspConnection({
      child,
      signal,
      timeoutMs: options.timeoutMs ?? MUSE_PROBE_TIMEOUT_MS,
      sigtermGraceMs: options.sigtermGraceMs,
      sigkillGraceMs: options.sigkillGraceMs,
      now,
      onNotification: (method, params) => {
        if (method === 'usage/changed') {
          recordUsage(params)
        } else if (method === 'account/changed') {
          conn.finish(
            museProbeFailure(
              'error',
              'usage-unavailable',
              'Muse account changed during the quota probe.',
              now()
            )
          )
        } else if (method === 'turn/completed') {
          onTurnCompleted?.(params)
        } else if (method === 'approval/request' || method === 'approval/requested') {
          // Never approve or wait on tool execution during a read-only quota probe.
          conn.finish(
            museProbeFailure(
              'error',
              'usage-unavailable',
              'Muse quota probe aborted because the turn requested tool approval.',
              now()
            )
          )
        }
      },
      onSettled: () => {
        onTurnCompleted?.(null)
        onTurnCompleted = null
      },
      onChildExitPending: options.onChildExitPending,
      resolve
    })

    if (conn.isSettled) {
      return
    }

    void (async () => {
      try {
        const initialized = expectMuseResponseOk(
          await conn.request('initialize', {
            clientInfo: { name: 'orca_quota_probe', version: '1' },
            capabilities: { experimentalApi: true, userInputDialogs: false }
          }),
          'initialize'
        )
        if (!isRecord(initialized.result) || initialized.result.experimentalApi !== true) {
          throw new Error('Muse did not enable the account verification API.')
        }
        if (conn.isSettled || !conn.send({ method: 'initialized' })) {
          return
        }

        const account = expectMuseResponseOk(await conn.request('account/read', {}), 'account/read')
        if (!isMuseSubscriptionLogin(account.result)) {
          throw new Error('Muse is not using a confirmed subscription login.')
        }

        // MSP 1.4 documents `model/list`; fail closed if discovery fails or yields no subscription model.
        const modelList = expectMuseResponseOk(await conn.request('model/list', {}), 'model/list')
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

        // Default-deny approvals and empty developerPrompt/mcpServers suppress project/memory/tool context.
        const started = expectMuseResponseOk(
          await conn.request('session/start', {
            commandId: uuidV7(now()),
            workspaceRoot,
            modelId: selectedModel,
            approvalMode: 'denyUnmatched',
            config: {
              developerPrompt: '',
              mcpServers: {}
            }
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
        const beforeTurn = expectMuseResponseOk(
          await conn.request('account/read', {}),
          'account/read'
        )
        if (!isMuseSubscriptionLogin(beforeTurn.result)) {
          throw new Error('Muse is not using a confirmed subscription login before the probe turn.')
        }
        if (conn.isSettled) {
          return
        }
        options.onTurnStarting?.()
        expectMuseResponseOk(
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
        if (
          !usage ||
          isMuseQuotaReadingStale(usage, now(), options.inactivityThresholdMinutes ?? 60)
        ) {
          const read = expectMuseResponseOk(await conn.request('usage/read', {}), 'usage/read')
          if (conn.isSettled) {
            return
          }
          recordUsage(isRecord(read.result) ? read.result.usage : null)
        }

        conn.finish(
          (usage && !isMuseQuotaReadingStale(usage, now(), options.inactivityThresholdMinutes ?? 60)
            ? usage
            : null) ??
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
  inactivityThresholdMinutes?: number
  onTurnStarting?: () => void
  onChildExitPending?: (exited: Promise<void>) => void
  onUsageAccount?: (accountHint: string | null) => void
}): Promise<ProviderRateLimits> {
  // Always isolate the probe in a fresh empty temp directory with minimal env and no shell/write tools.
  const isolatedCwd = await mkdtemp(path.join(os.tmpdir(), 'orca-muse-probe-'))
  try {
    await chmod(isolatedCwd, 0o700).catch(() => {})
    const child = spawnProcess({
      program: options.program,
      args: [...MUSE_SERVE_PROBE_ARGS],
      stdio: ['pipe', 'pipe', 'ignore'],
      cwd: isolatedCwd,
      env: buildSanitizedMuseProbeEnv(options.env)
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
      pid: child.pid,
      stdin: child.stdin,
      stdout: child.stdout,
      on: child.on.bind(child),
      kill: child.kill.bind(child)
    }
    return await readMuseUsageViaServe({
      child: probeChild,
      workspaceRoot: isolatedCwd,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      now: options.now,
      inactivityThresholdMinutes: options.inactivityThresholdMinutes,
      onTurnStarting: options.onTurnStarting,
      onChildExitPending: options.onChildExitPending,
      onUsageAccount: options.onUsageAccount
    })
  } finally {
    await rm(isolatedCwd, { recursive: true, force: true }).catch(() => {})
  }
}
