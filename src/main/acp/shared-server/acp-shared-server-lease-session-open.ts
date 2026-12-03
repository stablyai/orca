// Session-open and per-session RPC helpers for AcpSharedServerLease.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  PromptResponseSchema,
  SessionIdSchema,
  SetSessionConfigOptionResponseSchema,
  SetSessionModelResponseSchema,
  type CancelNotification,
  type PromptRequest,
  type PromptResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModelRequest,
  type SetSessionModelResponse
} from '../generated/acp-protocol.generated'
import type { AcpPromptRequest } from '../protocol/acp-prompt-request'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import {
  setupAcpSession,
  type AcpSessionStarted,
  type AcpSessionStartOptions
} from '../protocol/acp-session-setup'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServerHost } from './acp-shared-server-types'

export type AcpMeta = PromptRequest['_meta']
const withAcpMeta = (meta: AcpMeta): { _meta?: AcpMeta } => (meta ? { _meta: meta } : {})
const ForkSessionResponseSchema = lazyZodSchema(() => z.looseObject({ sessionId: SessionIdSchema }))
const ORPHAN_SESSION_CLOSE_TIMEOUT_MS = 5_000

export type LeaseInvoker = <T>(
  method: string,
  params: unknown,
  schema: z.ZodType<T>,
  received?: (r: T) => void,
  timeoutMs?: number | null,
  options?: AcpSessionCallOptions
) => Promise<T>

export async function sendLeaseFork(
  invoke: LeaseInvoker,
  sessionId: string,
  cwd: string
): Promise<string> {
  return (
    await invoke('session/fork', { sessionId, cwd, mcpServers: [] }, ForkSessionResponseSchema)
  ).sessionId
}

export async function sendLeaseSessionFreeExtension(
  initialize: () => Promise<unknown>,
  requestRaw: (method: string, params: unknown, timeoutMs: number | null) => Promise<unknown>,
  method: string,
  params: unknown,
  timeoutMs: number | null
): Promise<unknown> {
  if (!method.includes('/') || method.startsWith('session/')) {
    throw new Error(`Not an ACP extension method: ${method}`)
  }
  await initialize()
  return requestRaw(method, params, timeoutMs)
}

export function sendLeaseExtension(
  requestRaw: (method: string, params: unknown, timeoutMs: number) => Promise<unknown>,
  method: string,
  params: unknown,
  timeoutMs: number
): Promise<unknown> {
  if (!method.startsWith('_')) {
    throw new Error('ACP extension methods require an underscore')
  }
  return requestRaw(method, params, timeoutMs)
}

export function sendLeaseCancel(
  prompts: AcpPromptRequest,
  notify: (method: string, params: unknown) => Promise<void>,
  sessionId: string,
  options: { meta?: CancelNotification['_meta'] }
): Promise<void> {
  prompts.cancel()
  return notify('session/cancel', { sessionId, ...withAcpMeta(options.meta) })
}

export function sendLeasePrompt(
  prompts: AcpPromptRequest,
  invoke: LeaseInvoker,
  sessionId: string,
  prompt: PromptRequest['prompt'],
  meta: AcpMeta,
  received?: (response: PromptResponse) => void,
  rejected?: (error: unknown) => void
): Promise<PromptResponse> {
  const params: PromptRequest = { sessionId, prompt, ...withAcpMeta(meta) }
  return prompts.run((release) =>
    invoke(
      'session/prompt',
      params,
      PromptResponseSchema,
      (res) => {
        release()
        received?.(res)
      },
      null,
      {
        rejected: (err) => {
          if (!prompts.willRetry(err)) {
            release()
            rejected?.(err)
          }
        }
      }
    )
  )
}

export function sendLeaseSetModel(
  invoke: LeaseInvoker,
  sessionId: string,
  modelId: string,
  meta: AcpMeta,
  timeoutMs: number | null
): Promise<SetSessionModelResponse> {
  const params: SetSessionModelRequest = { sessionId, modelId, ...withAcpMeta(meta) }
  return invoke('session/set_model', params, SetSessionModelResponseSchema, undefined, timeoutMs)
}

export function sendLeaseSetConfigOption(
  invoke: LeaseInvoker,
  sessionId: string,
  configId: SetSessionConfigOptionRequest['configId'],
  value: SetSessionConfigOptionRequest['value'],
  meta: AcpMeta,
  received: ((response: SetSessionConfigOptionResponse) => void) | undefined,
  timeoutMs: number | null
): Promise<SetSessionConfigOptionResponse> {
  const params = { configId, sessionId, ...withAcpMeta(meta) }
  const request =
    typeof value === 'boolean'
      ? ({ ...params, value, type: 'boolean' } satisfies SetSessionConfigOptionRequest)
      : ({ ...params, value } satisfies SetSessionConfigOptionRequest)
  return invoke(
    'session/set_config_option',
    request,
    SetSessionConfigOptionResponseSchema,
    received,
    timeoutMs
  )
}

export async function closeSharedServerLeaseSession(
  host: AcpSharedServerHost,
  sessionId: string | null,
  timeoutMs: number
): Promise<boolean> {
  if (!sessionId || host.closed) {
    return true
  }
  return host
    .requestRaw('session/close', { sessionId }, timeoutMs)
    .then(() => true)
    .catch(() => host.exited)
}

function closeRejectedOrOrphanSession(host: AcpSharedServerHost, sessionId: string): void {
  if (!host.closed) {
    void host
      .requestRaw('session/close', { sessionId }, ORPHAN_SESSION_CLOSE_TIMEOUT_MS)
      .catch(() => undefined)
  }
}

export async function openSharedServerLeaseSession(input: {
  host: AcpSharedServerHost
  options: AcpSessionStartOptions
  isClosed: () => boolean
  initialize: () => ReturnType<AcpSharedServerHost['initialize']>
  trackPending: <T>(promise: Promise<T>) => Promise<T>
  call: LeaseInvoker
  bindSessionId: (sessionId: string) => void
  unbindSessionId: () => void
  onStarted: (started: AcpSessionStarted) => void
  received?: (started: AcpSessionStarted) => void
}): Promise<AcpSessionStarted> {
  const { host, options } = input
  if (input.isClosed()) {
    throw new AcpConnectionClosedError()
  }
  const initialized = await input.initialize()
  if (input.isClosed()) {
    throw new AcpConnectionClosedError()
  }
  const isNew = options.sessionId === undefined
  let accepted = false
  if (options.sessionId !== undefined) {
    input.bindSessionId(options.sessionId)
  } else {
    host.beginSessionCreate()
  }
  try {
    return await setupAcpSession(
      initialized,
      options,
      (method, params, schema, onResponse) =>
        method === 'authenticate' &&
        typeof params === 'object' &&
        params !== null &&
        'methodId' in params &&
        typeof params.methodId === 'string'
          ? input.trackPending(
              host.authenticate(params.methodId).then((res) => {
                const parsed = schema.parse(res)
                onResponse?.(parsed)
                return parsed
              })
            )
          : input.call(method, params, schema, onResponse),
      (started) => {
        if (input.isClosed()) {
          closeRejectedOrOrphanSession(host, started.sessionId)
          throw new AcpConnectionClosedError()
        }
        input.bindSessionId(started.sessionId)
        try {
          input.received?.(started)
        } catch (error) {
          input.unbindSessionId()
          closeRejectedOrOrphanSession(host, started.sessionId)
          throw error
        }
        // Only commit `started` after `received` accepts, so rejected resumes fall back cleanly to session/new.
        accepted = true
        input.onStarted(started)
      }
    )
  } catch (error) {
    if (!accepted && options.sessionId !== undefined) {
      input.unbindSessionId()
    }
    throw error
  } finally {
    if (isNew) {
      host.endSessionCreate()
    }
  }
}
