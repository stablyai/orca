// One `agentSessionAttachment.*` call on the host that holds a chat's attachment store.
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { AgentSessionAttachmentUploadTarget } from '#shared/agent-session/agent-session-attachments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { relayedWslHostCall } from '../../runtime/environments/relayed-wsl/relayed-wsl-host-calls'
import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { teammateViewCall } from '../../runtime/environments/teammate-view/teammate-view-channel'
import { isTeammateViewSelector } from '../../bots/team-share/teammate-view-caller'

export const ATTACHMENT_CALL_TIMEOUT_MS = 30_000

type AttachmentCallContext = AgentSessionAttachmentUploadTarget & {
  userDataPath: string
  /** Whether a window's own document asked; a teammate view answers nothing else. */
  fromWindow: boolean
  signal?: AbortSignal
}

type AgentSessionAttachmentCallOptions = {
  abort?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  onDispatched?: () => void
}

type AgentSessionAttachmentUploadMethod = Extract<
  TypedReplyMethod,
  `agentSessionAttachment.upload${string}`
>

/** One `agentSessionAttachment.*` call on the store's host; `abort` is the cleanup call, sent even
 *  after the transfer's signal fired. */
export type AgentSessionAttachmentCall = <Method extends AgentSessionAttachmentUploadMethod>(
  method: Method,
  params: RpcSendParams<Method>,
  options?: AgentSessionAttachmentCallOptions
) => Promise<unknown>

export function environmentCall(context: AttachmentCallContext): AgentSessionAttachmentCall {
  return async (method, params, options) => {
    if (isRuntimeEnvironmentManuallyDisconnected(context.environmentId)) {
      throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
    }
    const timeoutMs = options?.timeoutMs ?? ATTACHMENT_CALL_TIMEOUT_MS
    const signal = options?.abort ? undefined : (options?.signal ?? context.signal)
    // The abort is cleanup nobody asked for: it must never wake a host Orca stopped idle.
    const background = options?.abort === true
    const { environmentId, fromWindow } = context
    // In backend mode only the core knows the shares, and which views a paired server answers.
    const viewInCore = isTeammateViewSelector(environmentId) ? desktopServerCalls : undefined
    // A WSL host relayed through a paired machine goes on that machine's relay, naming the host.
    const response = await ((viewInCore
      ? null
      : teammateViewCall({ selector: environmentId, method, params }, fromWindow)) ??
      relayedWslHostCall(context.userDataPath, {
        selector: context.environmentId,
        method,
        params,
        timeoutMs,
        expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
        expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
        signal,
        background
      }) ??
      (viewInCore?.call ?? callRuntimeEnvironment)(
        context.userDataPath,
        context.environmentId,
        method,
        params,
        timeoutMs,
        context.expectedEnvironmentPairingRevision,
        undefined,
        {
          expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
          signal,
          onDispatched: options?.onDispatched,
          background,
          fromWindow
        }
      ))
    if (!response.ok) {
      throw new Error(response.error.message || response.error.code)
    }
    return response.result
  }
}

/** The id uploads go to: a selector resolves to its server's id, which the manual-disconnect check
 *  keys on. A relayed WSL host's id is kept whole: only its paired machine's relay reaches it. So is
 *  a teammate view answered in-process, which no saved server has. */
export const resolveAttachmentEnvironmentId = async (userDataPath: string, selector: string) =>
  parseRelayedWslHostEnvironmentId(selector) || isTeammateViewSelector(selector)
    ? selector
    : (await resolveEnvironment(userDataPath, selector)).id

/** The binary stream rides one host's own socket; a relayed WSL host and an in-process teammate view
 *  have none, so they take the chunked appends. */
export const streamedUploadContext = <T extends AttachmentCallContext>(context: T): T | undefined =>
  context.streamedUpload &&
  !parseRelayedWslHostEnvironmentId(context.environmentId) &&
  !isTeammateViewSelector(context.environmentId)
    ? context
    : undefined
