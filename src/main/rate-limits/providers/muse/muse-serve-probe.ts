import { chmod, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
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

// Disable session persistence, shell execution, and filesystem writes at the Muse host boundary.
export const MUSE_SERVE_PROBE_ARGS = [
  'serve',
  '--no-session-log',
  '--disable-shell',
  '--disable-write'
] as const

// Minimal allowlist so probe turns cannot inherit production credentials or unrelated secrets.
const ALLOWED_PROBE_ENV_KEYS = new Set(
  [
    'PATH HOME USER LOGNAME SHELL LANG LC_ALL LC_CTYPE TMPDIR TMP TEMP TZ',
    'XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS',
    'USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC PATHEXT PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) COMMONPROGRAMFILES',
    'HTTP_PROXY HTTPS_PROXY NO_PROXY SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS REQUESTS_CA_BUNDLE CURL_CA_BUNDLE',
    'MUSE_HOME MUSE_CONFIG_DIR MUSE_DATA_DIR MUSE_CACHE_DIR MUSE_STATE_DIR'
  ]
    .join(' ')
    .split(' ')
)

/** Builds a minimal sanitized environment for `muse serve` quota probes. */
export function buildSanitizedMuseProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && ALLOWED_PROBE_ENV_KEYS.has(key.toUpperCase())) {
      sanitized[key] = value
    }
  }
  sanitized.MUSE_NO_AUTO_UPDATE = '1'
  sanitized.MUSE_LOGIN = '0'
  sanitized.MUSE_LAUNCHER_INSTALL = '0'
  sanitized.MUSE_APPROVAL_MODE = 'denyUnmatched'
  sanitized.NO_COLOR = '1'
  return sanitized
}

function expectOk(message: JsonRpcMessage, step: string): JsonRpcMessage {
  if (message.error !== undefined) {
    const detail = isRecord(message.error) ? message.error.message : undefined
    throw new Error(`${step}: ${typeof detail === 'string' ? detail : 'failed'}`)
  }
  return message
}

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
      sigtermGraceMs: options.sigtermGraceMs,
      sigkillGraceMs: options.sigkillGraceMs,
      now,
      onNotification: (method, params) => {
        if (method === 'usage/changed') {
          usage = parseMuseServeUsage(params, now()) ?? usage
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

        // Default-deny approvals and empty developerPrompt/mcpServers suppress project/memory/tool context.
        const started = expectOk(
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
      now: options.now
    })
  } finally {
    await rm(isolatedCwd, { recursive: true, force: true }).catch(() => {})
  }
}
