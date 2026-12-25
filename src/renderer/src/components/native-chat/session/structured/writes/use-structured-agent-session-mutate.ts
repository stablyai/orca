import { useNativeChatPaneLifetimeEffect } from '../../../pane/ownership/native-chat-pane-lifetime'
// Give each press its own operation ID; join pending targeted Stops only for older hosts. Command settlement survives provider changes; late pane presentation does not.

import type { RpcMethodName } from '../../../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { AGENT_SESSION_GOAL_CONTROL_COPY as GOAL_COPY } from '../../../../../../../shared/agent-session/view/agent-session-goal-control-copy'
import { agentSessionGoalControlWords } from '../../goals/agent-session-goal-control-words'
import { useCallback, useContext, useRef } from 'react'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { queuedSpeedConfirmation } from '../../../queue/queued-speed-confirmation'
import type { AgentSessionWireRefusal } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AgentSessionMutationResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  agentSessionRefusalFailure,
  agentSessionThrownFailure,
  agentSessionWriteKindForMethod as writeKind,
  type AgentSessionWriteFailure
} from '../../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredSessionOperationId } from './structured-agent-session-operation-id'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { supportsStructuredAgentSessionQuietRepeatedStop } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { agentSessionWriteFailureText } from '../../../messages/notices/agent-session-write-notice-text'
import {
  joinStructuredAgentSessionStop,
  structuredAgentSessionStopIsJoinable
} from '../../../../../../../shared/agent-session/requests/structured-agent-session-stop-join'
import { useNativeChatViewRef } from '../../../pane/ownership/native-chat-view-memory'
import { queueBatchBlockText } from '../../../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { QUEUE_BATCH_METHOD } from '../../../../../../../shared/agent-session/view/structured-agent-session-queue-batch'

export type StructuredAgentSessionWriteOutcome<T> =
  | { kind: 'done'; value: T }
  /** Refused or failed, with what to tell the person and the fact it was worded from. */
  | { kind: 'not-done'; notice: string; failure: AgentSessionWriteFailure }
  /** Unavailable at entry, so nothing was dispatched. */
  | { kind: 'dropped' }

type ExecutionResult<T> = StructuredAgentSessionWriteOutcome<T> & {
  reportFailure?: (notice: string) => void
  queuedSpeed?: AgentSessionWireRefusal['queuedSpeed']
}

type WriteArgs = [
  method: RpcMethodName,
  fingerprintMethod: string,
  fields: Record<string, unknown>,
  operationId?: string
]

export type StructuredAgentSessionWrite = <T>(
  ...args: WriteArgs
) => Promise<StructuredAgentSessionWriteOutcome<T>>

/** A write whose failure is shown as a toast; the control that sent it is the way to try again. */
export type StructuredAgentSessionMutate = <T>(...args: WriteArgs) => Promise<T | null>

export type StructuredAgentSessionAction = {
  target: RuntimeClientTarget
  write: StructuredAgentSessionWrite
  mutate: StructuredAgentSessionMutate
}
export type AdmitStructuredAgentSessionAction = () => StructuredAgentSessionAction | null

/** Captures the issuing pane visit for late presentation, never command or draft settlement. */
export type CaptureStructuredAgentSessionPresentation = () => () => boolean

function notDone(
  failure: AgentSessionWriteFailure,
  fingerprintMethod: string,
  fields: Record<string, unknown>,
  agentName: string | undefined
): Extract<ExecutionResult<never>, { kind: 'not-done' }> {
  return {
    kind: 'not-done',
    notice: agentSessionWriteFailureText(
      failure,
      fingerprintMethod === QUEUE_BATCH_METHOD ? 'send' : writeKind(fingerprintMethod, fields),
      agentName ? { agentName } : {}
    ),
    failure,
    reportFailure: toast.error
  }
}

export function useStructuredAgentSessionMutate(args: {
  sessionId: string
  target: RuntimeClientTarget
  enabled?: boolean
  /** Capture the original press fence for host admission, including older hosts. */
  stateRef: { current: { fence: number | null } }
  agentName?: string
}): {
  write: StructuredAgentSessionWrite
  mutate: StructuredAgentSessionMutate
  admit: AdmitStructuredAgentSessionAction
  capturePresentation: CaptureStructuredAgentSessionPresentation
} {
  const { agentName, enabled = true, sessionId, stateRef, target } = args
  const confirm = useContext(ConfirmationDialogContext)
  // Kept with the chat tab: a view released mid-Stop joins the Stop already sent rather than sending another.
  const inFlightStops = useNativeChatViewRef(
    'inflight-stops',
    new Map<string, Promise<ExecutionResult<unknown>>>()
  )
  const presentation = useRef<Set<AbortController> | null>(null)
  const hostKey = structuredAgentSessionHostKey(target)
  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      const dialogs = enabled ? new Set<AbortController>() : null
      presentation.current = dialogs
      return () => {
        presentation.current = null
        // The app-wide dialog queue outlives the conversation occupying this pane.
        dialogs?.forEach((dialog) => dialog.abort())
      }
    }, [enabled, hostKey, sessionId])
  )
  const capturePresentation = useCallback(() => {
    const visit = presentation.current
    return () => visit !== null && presentation.current === visit
  }, [])

  const send = useCallback(
    async <T>(
      method: RpcMethodName,
      fingerprintMethod: string,
      fields: Record<string, unknown>,
      /** The fence when the press happened, read before any await, so a write never retargets. */
      pressedFence: number,
      operationId?: string
    ): Promise<ExecutionResult<T>> => {
      let result: AgentSessionMutationResult<T>
      try {
        result = await callStructuredAgentSession<AgentSessionMutationResult<T>>(target, method, {
          envelope: {
            sessionId,
            clientOperationId: operationId ?? structuredSessionOperationId(),
            expectedRuntimeFence: pressedFence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: fingerprintMethod,
              sessionId,
              fields
            })
          },
          ...fields
        })
      } catch (error) {
        return notDone(
          agentSessionThrownFailure(
            error,
            error instanceof RuntimeRpcCallError ? error.code : undefined
          ),
          fingerprintMethod,
          fields,
          agentName
        )
      }
      if (!result.ok) {
        const outcome = notDone(
          agentSessionRefusalFailure(result.refusal),
          fingerprintMethod,
          fields,
          agentName
        )
        const message = result.refusal.message
        const batchNotice =
          (fingerprintMethod === QUEUE_BATCH_METHOD ||
            fingerprintMethod === 'agentSession.queuedMessageSend') &&
          result.refusal.code === 'agent_session_operation_invalid'
            ? queueBatchBlockText(message, translate)
            : undefined
        if (batchNotice) {
          outcome.notice = batchNotice
          if (
            method === 'agentSession.queuedMessageSend' &&
            result.refusal.code === 'agent_session_operation_invalid'
          ) {
            const offer = result.refusal.queuedSpeed
            if (
              (offer?.current === 'fast' || offer?.current === 'standard') &&
              typeof offer.key === 'string' &&
              /^[0-9a-f]{64}$/.test(offer.key)
            ) {
              outcome.queuedSpeed = offer
            }
          }
        } else if (
          fingerprintMethod === 'agentSession.threadGoal' &&
          (message === GOAL_COPY.settingsRejected ||
            message === GOAL_COPY.settingsUnconfirmed ||
            message === GOAL_COPY.noGoal)
        ) {
          outcome.notice = agentSessionGoalControlWords(message)
        }
        return outcome
      }
      return { kind: 'done', value: result.value }
    },
    [agentName, sessionId, target]
  )

  const admit = useCallback((): StructuredAgentSessionAction | null => {
    const pressedFence = stateRef.current.fence
    const dialogs = presentation.current
    if (!enabled || dialogs === null || pressedFence === null) {
      return null
    }
    const isCurrent = capturePresentation()
    const execute = async <T>(
      method: RpcMethodName,
      fingerprintMethod: string,
      fields: Record<string, unknown>,
      operationId?: string
    ): Promise<ExecutionResult<T>> => {
      if (
        !structuredAgentSessionStopIsJoinable(fingerprintMethod, fields) ||
        (await supportsStructuredAgentSessionQuietRepeatedStop(target))
      ) {
        return send<T>(method, fingerprintMethod, fields, pressedFence, operationId)
      }
      // Older hosts lack quiet repeated Stops; retain joining until none remain supported. Only within one fence: a
      // Stop pressed after the runtime moved on must reach the new runtime.
      const key = `${hostKey}:${sessionId}:${pressedFence}:${method}:${JSON.stringify(fields)}`
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the key names the method and fields, so the joined promise is this very call and settles to its T.
      return joinStructuredAgentSessionStop(inFlightStops.current, key, () =>
        send<T>(method, fingerprintMethod, fields, pressedFence)
      ) as Promise<ExecutionResult<T>>
    }
    const mutate: StructuredAgentSessionMutate = async <T>(...writeArgs: WriteArgs) => {
      let outcome = await execute<T>(...writeArgs)
      const offer = outcome.queuedSpeed
      if (offer && confirm && isCurrent()) {
        const dialog = new AbortController()
        dialogs.add(dialog)
        const confirmed = await confirm({
          ...queuedSpeedConfirmation(offer.current),
          signal: dialog.signal
        }).finally(() => dialogs.delete(dialog))
        if (!confirmed || !isCurrent()) {
          return null
        }
        // The confirmation is a new operation on the original pane and runtime fence.
        const [method, fingerprintMethod, fields] = writeArgs
        outcome = await execute<T>(method, fingerprintMethod, {
          ...fields,
          currentSpeedKey: offer.key
        })
      }
      if (outcome.kind === 'not-done' && isCurrent()) {
        const report = outcome.reportFailure
        outcome.reportFailure = undefined
        report?.(outcome.notice)
      }
      return outcome.kind === 'done' ? outcome.value : null
    }
    return { target, write: execute, mutate }
  }, [
    capturePresentation,
    confirm,
    enabled,
    hostKey,
    inFlightStops,
    send,
    sessionId,
    stateRef,
    target
  ])

  const write = useCallback(
    async <T>(...writeArgs: WriteArgs): Promise<StructuredAgentSessionWriteOutcome<T>> =>
      admit()?.write<T>(...writeArgs) ?? { kind: 'dropped' },
    [admit]
  )
  const mutate = useCallback(
    async <T>(...writeArgs: WriteArgs): Promise<T | null> =>
      admit()?.mutate<T>(...writeArgs) ?? null,
    [admit]
  )

  return { write, mutate, admit, capturePresentation }
}
