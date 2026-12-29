import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { StructuredAgentResolutionOperation } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  runCodexAppServerSession,
  type CodexAppServerInvocation,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'
import { AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { modelCatalogWorkerSpawner } from '../../../native-chat/agent-model-catalog/agent-model-catalog-worker-spawn'
import { CONFIG_READ_TIMEOUT_MS } from '../launch/codex-configured-launch-defaults'
import {
  bundledCatalogSourceHome,
  CODEX_BUNDLED_FALLBACK_AFTER_MS,
  raceCodexModelCatalogProbeWithFallback,
  runCodexBundledModelCatalogFallback,
  type CodexModelCatalogSessionOutcome
} from './codex-model-catalog-bundled-fallback'

const CODEX_MODEL_CATALOG_ACCOUNT_READ_TIMEOUT_MS = 3_000

function codexCatalogSessionRunner(
  runSession: typeof runCodexAppServerSession | undefined
): typeof runCodexAppServerSession {
  const spawn = modelCatalogWorkerSpawner()
  const codexSpawn = spawn
    ? (program: string, spawnArgs: string[], options: Record<string, unknown>) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches spawnCodexAppServerProcess.
        spawn({ program, args: spawnArgs, ...options } as ProcessSpec)
    : undefined
  return runSession ?? ((inv, body) => runCodexAppServerSession(inv, body, codexSpawn))
}

function boundedCodexProbeRpc(rpc: CodexAppServerRpc, stopped: AbortSignal): CodexAppServerRpc {
  return {
    ...rpc,
    request: (method, params, options) => {
      if (stopped.aborted) {
        return Promise.reject(new Error('codex model catalog probe stopped'))
      }
      const timeoutMs =
        options?.timeoutMs ??
        (method === 'account/read'
          ? CODEX_MODEL_CATALOG_ACCOUNT_READ_TIMEOUT_MS
          : method === 'config/read'
            ? CONFIG_READ_TIMEOUT_MS
            : AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS)
      return rpc.request(method, params, { ...options, timeoutMs })
    }
  }
}

type CodexModelCatalogProbeRun = (
  invocation: CodexAppServerInvocation,
  body: (rpc: CodexAppServerRpc) => Promise<CodexModelCatalogSessionOutcome>
) => Promise<CodexModelCatalogSessionOutcome>

/**
 * Bounds the authenticated probe and races it with an isolated bundled catalog after 2.5s,
 * exposing the stopped state so primary progress is ignored after the fallback wins.
 */
export function codexCatalogProbeSession(input: {
  runSession?: typeof runCodexAppServerSession
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  listIn?: string | null
  accountHomePath: string
  operation?: StructuredAgentResolutionOperation
  signal?: AbortSignal
  fallbackAfterMs?: number
}): { run: CodexModelCatalogProbeRun; primaryStopped: () => boolean } {
  const base = codexCatalogSessionRunner(input.runSession)
  const primaryStop = new AbortController()
  const run: CodexModelCatalogProbeRun = (invocation, body) => {
    const primarySignal = input.signal
      ? AbortSignal.any([input.signal, primaryStop.signal])
      : primaryStop.signal
    const primary = base(
      {
        ...invocation,
        timeoutMs: AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS,
        signal: primarySignal
      },
      (rpc) => body(boundedCodexProbeRpc(rpc, primaryStop.signal))
    )
    return raceCodexModelCatalogProbeWithFallback({
      primary,
      stopPrimary: () => primaryStop.abort(),
      ...(input.signal ? { signal: input.signal } : {}),
      afterMs: input.fallbackAfterMs ?? CODEX_BUNDLED_FALLBACK_AFTER_MS,
      runFallback: (fallbackSignal) =>
        runCodexBundledModelCatalogFallback({
          runSession: base,
          command: input.command,
          args: input.args,
          env: input.env,
          sourceHome: bundledCatalogSourceHome(input.accountHomePath),
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.listIn ? { listIn: input.listIn } : {}),
          ...(input.operation ? { operation: input.operation } : {}),
          signal: fallbackSignal
        })
    })
  }
  return { run, primaryStopped: () => primaryStop.signal.aborted }
}
