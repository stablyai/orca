// One `agentSessionAttachment.*` call on the host that holds a chat's attachment store.
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { AgentSessionAttachmentUploadTarget } from '#shared/agent-session/agent-session-attachments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { shareIdOfSharedSelector } from '#shared/workspace/identity/shared-folder-workspace-id'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from '../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { relayedWslHostCall } from '../../runtime/environments/relayed-wsl/relayed-wsl-host-calls'
import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import {
  callRuntimeEnvironment,
  type ServerPairing
} from '../../runtime/environments/requests/runtime-environment-transport-routing'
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
  const pairing: ServerPairing = {}
  return async (method, params, options) => {
    const timeoutMs = options?.timeoutMs ?? ATTACHMENT_CALL_TIMEOUT_MS
    const signal = options?.abort ? undefined : (options?.signal ?? context.signal)
    // The abort is cleanup nobody asked for: it must never wake a host Orca stopped idle.
    const background = options?.abort === true
    const { environmentId, fromWindow } = context
    if (desktopServerCalls) {
      // In backend mode the core owns saved servers, relayed hosts, shares, and teammate views.
      const response = await desktopServerCalls.call(
        context.userDataPath,
        environmentId,
        method,
        params,
        timeoutMs,
        context.expectedEnvironmentPairingRevision,
        undefined,
        {
          expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
          signal,
          background,
          fromWindow,
          pairing
        }
      )
      if (!response.ok) {
        throw new Error(response.error.message || response.error.code)
      }
      return response.result
    }
    if (!fromWindow) {
      throw new Error(
        isTeammateViewOwner(environmentId)
          ? 'unknown_tab_list_person'
          : 'Calling a paired server requires an Orca window.'
      )
    }
    if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
      throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
    }
    // A WSL host relayed through a paired machine goes on that machine's relay, naming the host.
    const response = await (teammateViewCall(
      { selector: environmentId, method, params },
      fromWindow
    ) ??
      relayedWslHostCall(context.userDataPath, {
        selector: environmentId,
        method,
        params,
        timeoutMs,
        expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision,
        expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
        signal,
        background
      }) ??
      callRuntimeEnvironment(
        context.userDataPath,
        environmentId,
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
 *  keys on. Backend mode keeps the selector for the core; relayed WSL hosts, teammate views, and
 *  shared agents have no saved server row here. */
export const resolveAttachmentEnvironmentId = async (userDataPath: string, selector: string) =>
  desktopServerCalls ||
  parseRelayedWslHostEnvironmentId(selector) ||
  isTeammateViewOwner(selector) ||
  shareIdOfSharedSelector(selector)
    ? selector
    : (await resolveEnvironment(userDataPath, selector)).id

/** The binary stream rides one host's own socket; backend mode, a relayed WSL host, and an
 *  in-process teammate view have none here, so they take the chunked appends. */
export const streamedUploadContext = <T extends AttachmentCallContext>(context: T): T | undefined =>
  !desktopServerCalls &&
  context.streamedUpload &&
  !parseRelayedWslHostEnvironmentId(context.environmentId) &&
  !isTeammateViewSelector(context.environmentId)
    ? context
    : undefined
