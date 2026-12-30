import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { AgentSessionRevealReply } from '../../../../../shared/rpc-contract/structured-agent-session/agent-session-rpc-results'
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure,
  type StructuredSessionOpenSource,
  type StructuredSessionOpenTarget
} from '../../../../../shared/agent-session/view/open-structured-agent-session'
import { unreachableOpenFailure } from '../../../../../shared/agent-session/view/structured-session-open-failure-detail'
import { STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrchestrationPartyLocationResult } from '../../../../../shared/orchestration/orchestration-caller-status'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'
import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../workspace/ownership/worktree-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  captureWebSessionCloseIntentSequence,
  clearWebSessionCloseIntentsForSession
} from '@/runtime/web-session-tabs-sync/closing/web-session-close-intent'
import { refreshLocalStructuredSessionWorktreeTabs } from '@/runtime/local-structured-session-tabs-sync/inventory-refresh'
import { structuredAgentSessionFocusOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { framesDrawWorkspace } from '@/runtime/workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import { frameDrawnServerWorkspaceIds } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'

export const STRUCTURED_SESSION_RESTORE_TIMEOUT_MS = 5_000

export type RevealTabPlacement = NonNullable<RpcSendParams<'agentSession.reveal'>['tabPlacement']>

export type StructuredSessionInventoryReadOptions = {
  minimumReceivedFrame?: number
  signal?: AbortSignal
  current?: () => boolean
  noWake?: boolean
}

/** Keep distinct remedies: retry unreachable hosts, stop on a confirmed missing record, or update incompatible hosts/adapters. Failure to answer never proves a chat is gone. */
export type StructuredSessionRevealOutcome =
  | StructuredSessionOpenTarget
  | StructuredSessionOpenFailure
  | 'gone'
  | 'host-cannot-open'
  | 'unreachable'

/** The chat an open is for, when the source names one before the host answers. */
export function openingSessionId(source: StructuredSessionOpenSource): string | undefined {
  return source.kind === 'history'
    ? source.structuredSession.sessionId
    : source.kind === 'notification'
      ? source.sessionId
      : (source.party.orcaSessionId ??
        source.fallback?.sessionId ??
        parseOrcaSessionAddress(source.party.address) ??
        undefined)
}

export function callStructuredSessionParty(
  owner: RuntimeClientTarget,
  method: 'orchestration.partyLocation' | 'orchestration.partyOpen',
  address: string,
  messageIds: readonly string[],
  options?: {
    beforeSend?: () => void
    admissionSignal?: AbortSignal
    wake?: boolean
    personAsked?: boolean
  }
): Promise<OrchestrationPartyLocationResult> {
  return callRuntimeRpc<RpcResultByMethod[typeof method]>(
    owner,
    method,
    { address, ...(messageIds.length ? { messageIds } : {}) },
    { timeoutMs: STRUCTURED_SESSION_RESTORE_TIMEOUT_MS, ...options }
  )
}

/** Only revealed promises a tab; preserve distinct retry/missing/update outcomes for the other replies. */
export async function revealStructuredSession(target: {
  worktreeId: string
  tabPlacement?: RevealTabPlacement
  sessionId: string
  target?: RuntimeClientTarget
  signal?: AbortSignal
  admissionSignal?: AbortSignal
  beforeSend?: () => void
  noWake?: boolean
}): Promise<StructuredSessionRevealOutcome> {
  const closeIntentCutoff = captureWebSessionCloseIntentSequence()
  const host =
    target.target ??
    runtimeTargetForOwnerEnvironment(
      runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), target.worktreeId)
    )
  // Probe the answering paired host’s build; the local host shares this build and needs no probe.
  if (host.kind === 'environment') {
    let supported: boolean
    try {
      throwIfSignalAborted(target.admissionSignal)
      // Race even cached probe promises: an older unbounded probe must not hold the session’s in-flight guard forever.
      supported = await withStructuredSessionRestoreTimeout(
        runtimeEnvironmentSupportsCapability(
          host.environmentId,
          STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY,
          STRUCTURED_SESSION_RESTORE_TIMEOUT_MS,
          target.admissionSignal,
          target.noWake
        ),
        { signal: target.admissionSignal ?? target.signal }
      )
    } catch (error) {
      // Only a version block proves age; other probe failures say nothing about the chat (as in remote-agent-session-launch).
      return isRuntimeCompatBlockError(error) ? 'host-cannot-open' : unreachableOpenFailure(error)
    }
    if (!supported) {
      return 'host-cannot-open'
    }
  }
  let result: AgentSessionRevealReply | undefined
  try {
    const request = callRuntimeRpc(
      host,
      'agentSession.reveal',
      // A shared agent's host moves only the asking window, never its owner's.
      {
        sessionId: target.sessionId,
        ...(answersAsTeammateDevice(host)
          ? { navigation: 'caller' }
          : target.tabPlacement
            ? { tabPlacement: target.tabPlacement }
            : {})
      },
      {
        timeoutMs: STRUCTURED_SESSION_RESTORE_TIMEOUT_MS,
        admissionSignal: target.admissionSignal,
        ...(target.noWake ? { wake: false, personAsked: false } : {}),
        beforeSend:
          target.beforeSend ??
          (target.signal ? () => throwIfSignalAborted(target.signal) : undefined)
      }
    )
    result = await (target.beforeSend
      ? request
      : withStructuredSessionRestoreTimeout(request, { signal: target.signal }))
  } catch (error) {
    return unreachableOpenFailure(error)
  }
  if (result?.ok === true) {
    const opened = {
      sessionId: result.sessionId,
      worktreeId: result.workspaceId,
      agent: result.agent
    }
    clearWebSessionCloseIntentsForSession(
      structuredAgentSessionFocusOwner(host),
      opened,
      closeIntentCutoff
    )
    await waitForRevealedTabFrame(host, opened.worktreeId, result.frameSeq, target.signal)
    return opened
  }
  // Distinguish a missing record from an existing record the host cannot open; only the first means gone.
  if (result?.refusal?.code === 'agent_session_workspace_removed') {
    return structuredSessionOpenFailure(result.refusal)
  }
  return result?.refusal?.code === 'agent_session_identity_required'
    ? 'gone'
    : result?.refusal?.code === 'agent_session_operation_unknown'
      ? unreachableOpenFailure(result.refusal)
      : 'host-cannot-open'
}

/** Where the host's layout frames draw the workspace in this window, only the reply's frame can add the tab. */
async function waitForRevealedTabFrame(
  host: RuntimeClientTarget,
  worktreeId: string,
  frameSeq: number | undefined,
  signal: AbortSignal | undefined
): Promise<void> {
  const drawnByFrames =
    host.kind === 'environment'
      ? frameDrawnServerWorkspaceIds(host.environmentId)?.has(worktreeId)
      : framesDrawWorkspace(useAppStore.getState())(worktreeId)
  if (!drawnByFrames) {
    return
  }
  const drawn = new Promise<void>((resolve) =>
    afterLayoutFrame(frameSeq, resolve, layoutFramePositionKey(host))
  )
  // The reveal itself succeeded: a stalled stream leaves the verdict to the tab lookup.
  await withStructuredSessionRestoreTimeout(drawn, { signal }).catch(() => undefined)
}

/** Materializes the chat's tab from the paired server's own list, within the restore deadline. */
export async function refreshPairedStructuredSessionTab(
  environmentId: string,
  worktreeId: string,
  sessionId: string,
  options: StructuredSessionInventoryReadOptions
): Promise<void> {
  const timeout = new AbortController()
  await withStructuredSessionRestoreTimeout(
    import('@/runtime/web-session-tabs-sync/inventory/paired-chat-tab-reply').then(
      ({ readPairedChatTab }) =>
        readPairedChatTab({
          environmentId,
          worktreeId,
          sessionId,
          timeoutMs: STRUCTURED_SESSION_RESTORE_TIMEOUT_MS,
          minimumReceivedFrame: options.minimumReceivedFrame,
          signal: options.signal
            ? AbortSignal.any([options.signal, timeout.signal])
            : timeout.signal,
          current: options.current ?? (() => true),
          noWake: options.noWake
        })
    ),
    { onTimeout: () => timeout.abort() }
  )
}

/** Reapplies the current version too: an earlier read may have dropped the chat for a close since undone. */
export async function refreshLocalStructuredSessionTab(worktreeId: string): Promise<void> {
  await withStructuredSessionRestoreTimeout(
    refreshLocalStructuredSessionWorktreeTabs(worktreeId, { reacceptCurrentVersion: true })
  )
}

export async function withStructuredSessionRestoreTimeout<T>(
  promise: Promise<T>,
  options?: { signal?: AbortSignal; onTimeout?: () => void }
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      waitForPromiseWithSignal(promise, options?.signal),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          options?.onTimeout?.()
          reject(new Error('structured_session_restore_timeout'))
        }, STRUCTURED_SESSION_RESTORE_TIMEOUT_MS)
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}
