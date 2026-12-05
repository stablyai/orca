// Per-session ACP RPC method wrappers for AcpSharedServerLease.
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

import { registerPooledProviderRelayChat } from '../../provider-relay/app-provider-relays'
import type { AcpPromptTracking } from '../process/acp-structured-connection'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'
import type { AcpKeptLeaseHandle, AcpSharedServerKeep } from './acp-shared-server-keep'
import type { AcpSharedServerHost } from './acp-shared-server-types'

export function sendLeasePrompt(
  prompts: AcpPromptRequest,
  invoke: LeaseInvoker,
  sessionId: string,
  prompt: PromptRequest['prompt'],
  meta: AcpMeta,
  received?: (response: PromptResponse) => void,
  rejected?: (error: unknown) => void,
  onId?: (id: number) => void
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
        ...(onId ? { onId } : {}),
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

export function sendTrackedLeasePrompt(input: {
  keep: AcpSharedServerKeep | undefined
  chatId: string | undefined
  prompts: AcpPromptRequest
  invoke: LeaseInvoker
  providerSessionId: string
  prompt: PromptRequest['prompt']
  meta: AcpMeta
  received?: (response: PromptResponse) => void
  rejected?: (error: unknown) => void
  tracking?: AcpPromptTracking
}): Promise<PromptResponse> {
  const { keep, chatId, providerSessionId } = input
  let trackedId: number | null = null
  const endPrompt = (): void => {
    if (trackedId !== null && keep) {
      const id = trackedId
      trackedId = null
      if (chatId) {
        keep.state.recordPromptSettled(chatId, id, keep.ackFloor.currentSeq)
      }
      keep.ackFloor.notePromptEnd(providerSessionId, id)
    }
  }
  return sendLeasePrompt(
    input.prompts,
    input.invoke,
    providerSessionId,
    input.prompt,
    input.meta,
    (res) => {
      endPrompt()
      input.received?.(res)
    },
    (err) => {
      endPrompt()
      input.rejected?.(err)
    },
    (id) => {
      trackedId = id
      if (keep) {
        keep.ackFloor.notePromptStart(providerSessionId, id)
        if (chatId) {
          keep.state.recordPromptStart(chatId, {
            requestId: id,
            clientMessageId: input.tracking?.clientMessageId ?? '',
            ...(input.tracking?.commandTurnId
              ? { commandTurnId: input.tracking.commandTurnId }
              : {}),
            sentAtSeq: keep.ackFloor.currentSeq
          })
        }
      }
    }
  )
}

export function recordLeaseSessionStart(
  keep: AcpSharedServerKeep | undefined,
  chatId: string | undefined,
  workload: string | undefined,
  started: AcpSessionStarted
): void {
  if (!keep || !chatId || !workload) {
    return
  }
  const startMethod =
    started.kind === 'new'
      ? 'session/new'
      : started.kind === 'load'
        ? 'session/load'
        : 'session/resume'
  keep.state.recordSessionStart({
    chatId,
    workload,
    providerSessionId: started.sessionId,
    startMethod,
    startResponse: started.response
  })
}

export function registerPooledLease(
  host: AcpSharedServerHost,
  lease: AcpKeptLeaseHandle & { readonly kept: unknown; readonly keepable: boolean },
  isClosed: () => boolean
): () => void {
  if (!host.keep || !lease.sessionId || !lease.keepable) {
    return () => {}
  }
  return registerPooledProviderRelayChat(lease.sessionId, {
    reattached: () => lease.kept !== null && !isClosed() && !host.exited,
    keepable: () => lease.keepable && !isClosed() && !host.exited,
    detachForQuit: async (open) => {
      host.keep?.detachForQuit(lease, open)
      return true
    }
  })
}

export function sendLeaseSetModel(
  invoke: LeaseInvoker,
  sessionId: string,
  modelId: string,
  meta: AcpMeta,
  timeoutMs: number | null,
  keep?: AcpSharedServerKeep,
  chatId?: string
): Promise<SetSessionModelResponse> {
  const params: SetSessionModelRequest = { sessionId, modelId, ...withAcpMeta(meta) }
  return invoke(
    'session/set_model',
    params,
    SetSessionModelResponseSchema,
    undefined,
    timeoutMs
  ).then((res) => {
    if (chatId) {
      keep?.state.recordModelChange(chatId, modelId)
    }
    return res
  })
}

export function sendLeaseSetConfigOption(
  invoke: LeaseInvoker,
  sessionId: string,
  configId: SetSessionConfigOptionRequest['configId'],
  value: SetSessionConfigOptionRequest['value'],
  meta: AcpMeta,
  received: ((response: SetSessionConfigOptionResponse) => void) | undefined,
  timeoutMs: number | null,
  keep?: AcpSharedServerKeep,
  chatId?: string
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
  ).then((res) => {
    if (chatId && Array.isArray(res.configOptions)) {
      keep?.state.recordConfigOptions(chatId, res.configOptions)
    }
    return res
  })
}
