// Per-session ACP RPC method wrappers for AcpSharedServerLease.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  PromptResponseSchema,
  SessionIdSchema,
  SetSessionConfigOptionResponseSchema,
  SetSessionModeResponseSchema,
  SetSessionModelResponseSchema,
  type CancelNotification,
  type PromptRequest,
  type PromptResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type SetSessionModelRequest,
  type SetSessionModelResponse
} from '../generated/acp-protocol.generated'
import type { AcpPromptRequest, AcpPromptRequestObserver } from '../protocol/acp-prompt-request'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'
import { AcpConnectionClosedError } from '../transport/acp-errors'

export type AcpMeta = PromptRequest['_meta']
const withAcpMeta = (meta: AcpMeta): { _meta?: AcpMeta } => (meta ? { _meta: meta } : {})
const ForkSessionResponseSchema = lazyZodSchema(() => z.looseObject({ sessionId: SessionIdSchema }))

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

/** Refuses a cancel before the lease opens a session, then sends it to that session. */
export function sendLeaseCancelForLease(
  prompts: AcpPromptRequest,
  notify: (method: string, params: unknown) => Promise<void>,
  started: AcpSessionStarted | undefined,
  leaseClosed: boolean,
  options: { meta?: CancelNotification['_meta'] }
): Promise<void> {
  if (!started || leaseClosed) {
    return Promise.reject(
      started ? new AcpConnectionClosedError() : new Error('ACP session has not started')
    )
  }
  return sendLeaseCancel(prompts, notify, started.sessionId, options)
}

export function sendLeasePrompt(
  prompts: AcpPromptRequest,
  invoke: LeaseInvoker,
  sessionId: string,
  prompt: PromptRequest['prompt'],
  meta: AcpMeta,
  received?: (response: PromptResponse) => void,
  rejected?: (error: unknown) => void,
  busyObserver?: AcpPromptRequestObserver
): Promise<PromptResponse> {
  const params: PromptRequest = { sessionId, prompt, ...withAcpMeta(meta) }
  return prompts.run(
    (release) =>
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
      ),
    busyObserver
  )
}

export function sendLeaseSetMode(
  invoke: LeaseInvoker,
  sessionId: string,
  modeId: SetSessionModeRequest['modeId'],
  meta: AcpMeta,
  received: ((response: SetSessionModeResponse) => void) | undefined,
  timeoutMs: number | null
): Promise<SetSessionModeResponse> {
  const params: SetSessionModeRequest = { sessionId, modeId, ...withAcpMeta(meta) }
  return invoke('session/set_mode', params, SetSessionModeResponseSchema, received, timeoutMs)
}

export function sendLeaseSetModel(
  invoke: LeaseInvoker,
  sessionId: string,
  modelId: string,
  meta: AcpMeta,
  received: ((response: SetSessionModelResponse) => void) | undefined,
  timeoutMs: number | null
): Promise<SetSessionModelResponse> {
  const params: SetSessionModelRequest = { sessionId, modelId, ...withAcpMeta(meta) }
  return invoke('session/set_model', params, SetSessionModelResponseSchema, received, timeoutMs)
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
