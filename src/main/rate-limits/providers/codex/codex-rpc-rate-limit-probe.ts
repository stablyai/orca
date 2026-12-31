import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { extractCodexAuthError } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import { codexSpawnEnoent, isSpawnEnoent } from '../../../codex-cli/windows-only-agent-cli'
import {
  excerptAgentFailureOutput,
  sanitizeAgentFailureDetail
} from '../../../../shared/source-control/ai/generation/commit-message-agent-output'
import { onHostShutdown } from '../../../host/host-shutdown-state'
import { awaitProviderChildSpawn } from '../../../provider-process/provider-child'
import { withMacTailscaleDnsHint } from '../../../network/macos-tailscale-dns-diagnostic'
import { mapCodexRpcRateLimits, type RpcRateLimitsResponse } from './codex-rpc-rate-limit-mapper'
import {
  classifyCodexProbeContact,
  classifyCodexRpcErrorFailureKind,
  type CodexProbeContact
} from './codex-rpc-failure-kind'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { mapRpcConsumeOutcome } from './codex-reset-credit-client'

const MAX_DIAGNOSTIC_OUTPUT_LENGTH = 100_000
const JSON_RPC_INVALID_REQUEST = -32600
const JSON_RPC_METHOD_NOT_FOUND = -32601

/** Older Codex CLIs without `account/rateLimitResetCredit/consume` return -32601; callers fall back to HTTP. */
export class CodexRpcMethodUnsupportedError extends Error {}

type RpcResponse = { id: number; result?: unknown; error?: { code: number; message: string } }
type RpcDataStream = {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  off(event: 'data', listener: (chunk: Buffer) => void): unknown
}
type RpcInputStream = {
  write(data: string): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
}
type CodexRpcCloseListener = (code: number | null, signal: NodeJS.Signals | null) => void

export type CodexRpcRateLimitChild = {
  readonly pid?: number
  readonly ready?: Promise<void>
  stdin: RpcInputStream
  stdout: RpcDataStream
  stderr: RpcDataStream
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: CodexRpcCloseListener): unknown
  once(event: 'close', listener: CodexRpcCloseListener): unknown
  off(event: 'error', listener: (error: Error) => void): unknown
  off(event: 'close', listener: CodexRpcCloseListener): unknown
}

type CodexAppServerBaseOptions = {
  child: CodexRpcRateLimitChild
  codexCommand: string
  initTimeoutMs: number
  rpcTimeoutMs: number
  signal?: AbortSignal
  onSpawnError?: (error: Error) => void
  onContact?: (contact: CodexProbeContact) => void
  terminate: () => Promise<void>
}

type CodexAppServerRpcResult =
  | { kind: 'ok'; result: unknown }
  | { kind: 'rpc-error'; code: number; message: string; stderr: string }
  | { kind: 'spawn-error'; error: Error; stderr: string }
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null; stderr: string }
  | { kind: 'timeout'; stderr: string }
  | { kind: 'aborted' }

function runCodexAppServerRequest(
  options: CodexAppServerBaseOptions & { method: string; params?: unknown }
): Promise<CodexAppServerRpcResult> {
  return new Promise<CodexAppServerRpcResult>((resolve) => {
    const { child, signal } = options
    let buffer = ''
    let stderr = ''
    let resolved = false
    let rpcId = 0
    let requestId: number | null = null
    let timeout: ReturnType<typeof setTimeout> | null = null
    let unsubscribeShutdown = (): void => {}

    function cleanupListeners(): void {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      unsubscribeShutdown()
      unsubscribeShutdown = () => {}
      signal?.removeEventListener('abort', onAbort)
      child.stdout.off('data', onStdoutData)
      child.stderr.off('data', onStderrData)
      child.off('error', onChildError)
      child.off('close', onClose)
    }

    function settle(result: CodexAppServerRpcResult, kill = false): void {
      if (resolved) {
        return
      }
      resolved = true
      options.onContact?.(classifyCodexProbeContact(result, requestId !== null))
      cleanupListeners()
      if (kill) {
        void options.terminate().then(
          () => resolve(result),
          () => resolve(result)
        )
        return
      }
      resolve(result)
    }

    function onAbort(): void {
      settle({ kind: 'aborted' }, true)
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    unsubscribeShutdown = onHostShutdown(onAbort)
    if (resolved) {
      return
    }

    function armRpcDeadline(deadlineMs: number): void {
      if (timeout) {
        clearTimeout(timeout)
      }
      timeout = setTimeout(() => settle({ kind: 'timeout', stderr }, true), deadlineMs)
    }
    const armInitDeadline = (): void => {
      if (!resolved && requestId === null) {
        armRpcDeadline(options.initTimeoutMs)
      }
    }
    if (child.pid === undefined && child.ready) {
      void awaitProviderChildSpawn(child).then(armInitDeadline)
    } else {
      armInitDeadline()
    }

    function sendRpc(method: string, params?: unknown): number {
      const id = ++rpcId
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })}\n`)
      return id
    }

    function onStderrData(chunk: Buffer): void {
      stderr += chunk.toString()
      if (stderr.length > MAX_DIAGNOSTIC_OUTPUT_LENGTH) {
        stderr = stderr.slice(-MAX_DIAGNOSTIC_OUTPUT_LENGTH)
      }
    }
    function onChildError(error: Error): void {
      options.onSpawnError?.(error)
      settle({ kind: 'spawn-error', error, stderr }, true)
    }
    function onStdinError(error: Error): void {
      settle({ kind: 'spawn-error', error, stderr }, true)
    }
    function detachStdinErrorListener(): void {
      child.stdin.off('error', onStdinError)
    }
    function onClose(code: number | null, closeSignal: NodeJS.Signals | null): void {
      settle({ kind: 'exit', code, signal: closeSignal, stderr })
    }

    let initId: number
    const settleRpcError = (err: { code: number; message: string }): void =>
      settle({ kind: 'rpc-error', code: err.code, message: err.message, stderr }, true)

    function onStdoutData(chunk: Buffer): void {
      buffer += chunk.toString()
      let newlineIdx: number
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim()
        buffer = buffer.slice(newlineIdx + 1)
        if (!line) {
          continue
        }
        try {
          const message = JSON.parse(line) as RpcResponse
          if (message.id == null) {
            continue
          }
          if (message.id === initId) {
            if (message.error) {
              settleRpcError(message.error)
              return
            }
            armRpcDeadline(options.rpcTimeoutMs)
            try {
              child.stdin.write(
                `${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`
              )
              requestId = sendRpc(options.method, options.params)
            } catch (error) {
              onStdinError(error instanceof Error ? error : new Error(String(error)))
            }
            continue
          }
          if (requestId === null || message.id !== requestId || resolved) {
            continue
          }
          if (message.error) {
            settleRpcError(message.error)
            return
          }
          settle({ kind: 'ok', result: message.result }, true)
        } catch {
          // Non-JSON output from the RPC server is not part of the protocol stream.
        }
      }
    }

    child.stdin.on('error', onStdinError)
    child.stdout.on('data', onStdoutData)
    child.stderr.on('data', onStderrData)
    child.on('error', onChildError)
    child.once('close', detachStdinErrorListener)
    child.on('close', onClose)

    try {
      initId = sendRpc('initialize', { clientInfo: { name: 'orca', version: '1.0.0' } })
    } catch (error) {
      onStdinError(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function codexRpcErrorResult(
  error: string,
  status: 'error' | 'unavailable' = 'error',
  failureKind?: ReturnType<typeof classifyCodexRpcErrorFailureKind>
): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...(failureKind ? { usageMetadata: { failureKind } } : {})
  }
}

function formatCodexRpcFailure(
  response: Exclude<CodexAppServerRpcResult, { kind: 'ok' | 'aborted' | 'timeout' }>,
  codexCommand: string
): { message: string; missingBinary: boolean } {
  let rawMessage: string
  if (response.kind === 'exit') {
    rawMessage = describeCodexRpcExit(response.code, response.signal, response.stderr)
  } else if (response.kind === 'spawn-error') {
    const enoent = isSpawnEnoent(response.error) ? codexSpawnEnoent(codexCommand) : null
    if (enoent) {
      return { message: enoent.message, missingBinary: enoent.missing }
    }
    rawMessage = response.error.message
  } else {
    rawMessage = response.message
  }
  return {
    message: withMacTailscaleDnsHint(rawMessage, response.stderr),
    missingBinary: false
  }
}

export async function readCodexRateLimitsViaRpc(
  options: Omit<CodexAppServerBaseOptions, 'signal'> & { fetchOptions?: CodexRateLimitFetchOptions }
): Promise<ProviderRateLimits> {
  const response = await runCodexAppServerRequest({
    ...options,
    signal: options.fetchOptions?.signal,
    method: 'account/rateLimits/read'
  })
  if (response.kind === 'ok') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shared mapper reads only optional fields from the Codex rate-limit reply.
    return mapCodexRpcRateLimits(response.result as RpcRateLimitsResponse)
  }
  if (response.kind === 'aborted') {
    return abortedCodexRateLimitResult()
  }
  if (response.kind === 'timeout') {
    return codexRpcErrorResult('RPC timeout')
  }
  const { message, missingBinary } = formatCodexRpcFailure(response, options.codexCommand)
  const failureKind =
    response.kind === 'rpc-error' ? classifyCodexRpcErrorFailureKind(response.message) : undefined
  return codexRpcErrorResult(message, missingBinary ? 'unavailable' : 'error', failureKind)
}

export async function consumeCodexResetCreditViaRpc(
  options: CodexAppServerBaseOptions & { idempotencyKey: string }
): Promise<CodexRateLimitResetOutcome> {
  const response = await runCodexAppServerRequest({
    ...options,
    method: 'account/rateLimitResetCredit/consume',
    params: { idempotencyKey: options.idempotencyKey }
  })
  if (response.kind === 'ok') {
    return mapRpcConsumeOutcome(response.result)
  }
  if (response.kind === 'aborted' || response.kind === 'timeout') {
    throw new Error(response.kind === 'aborted' ? 'Codex reset aborted' : 'Codex reset timed out')
  }
  if (
    response.kind === 'rpc-error' &&
    (response.code === JSON_RPC_METHOD_NOT_FOUND ||
      (response.code === JSON_RPC_INVALID_REQUEST && response.message.includes('unknown variant')))
  ) {
    throw new CodexRpcMethodUnsupportedError(response.message)
  }
  const { message } = formatCodexRpcFailure(response, options.codexCommand)
  throw new Error(response.kind === 'rpc-error' ? `Codex reset failed: ${message}` : message)
}

// Reauthentication classification and surfaced diagnostics must share the same sanitized text.
function describeCodexRpcExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string
): string {
  if (extractCodexAuthError(stderr)) {
    // Fixed copy cannot leak paths/tokens and is exactly what the renderer classifies.
    return 'Your ChatGPT session could not be refreshed. Please sign in again.'
  }
  const reason =
    code !== null ? `exit code ${code}` : signal ? `signal ${signal}` : 'no exit status'
  const detail = sanitizeAgentFailureDetail(excerptAgentFailureOutput('', stderr))
  return detail
    ? `Codex RPC process exited (${reason}): ${detail}`
    : `Codex RPC process exited (${reason})`
}
