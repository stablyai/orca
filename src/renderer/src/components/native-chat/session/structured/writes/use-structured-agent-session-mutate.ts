import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { useNativeChatPaneLifetimeEffect } from '../../../pane/ownership/native-chat-pane-lifetime'
// Give each press its own operation ID; join pending targeted Stops only for older hosts. Command settlement survives provider changes; late pane presentation does not.

import { AGENT_SESSION_GOAL_CONTROL_COPY as GOAL_COPY } from '../../../../../../../shared/agent-session/view/agent-session-goal-control-copy'
import { agentSessionGoalControlWords } from '../../goals/agent-session-goal-control-words'
import { useCallback, useRef } from 'react'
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
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import {
  joinStructuredAgentSessionStop,
  structuredAgentSessionStopIsJoinable
} from '../../../../../../../shared/agent-session/requests/structured-agent-session-stop-join'
import { useNativeChatViewRef } from '../../../pane/ownership/native-chat-view-memory'
import { queueBatchBlockText } from '../../../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { QUEUE_BATCH_METHOD } from '../../../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'

export type StructuredAgentSessionWriteOutcome<T> =
  | { kind: 'done'; value: T }
  /** Refused or failed, with what to tell the person and the fact it was worded from. */
  | { kind: 'not-done'; notice: string; failure: AgentSessionWriteFailure }
  /** Unavailable at entry, so nothing was dispatched. */
  | { kind: 'dropped' }

type ExecutionResult<T> = StructuredAgentSessionWriteOutcome<T> & {
  reportFailure?: (notice: string) => void
}

/** The methods that take a mutation envelope and answer with its receipt. */
export type StructuredAgentSessionWriteMethod = {
  [
    Method in TypedReplyMethod
  ]: RpcResultByMethod[Method] extends AgentSessionMutationResult<unknown> ? Method : never
}[TypedReplyMethod]

export type StructuredAgentSessionWriteValue<Method extends StructuredAgentSessionWriteMethod> =
  Extract<RpcResultByMethod[Method], { ok: true }>['value']

type WriteArgs<
  Method extends StructuredAgentSessionWriteMethod,
  Fields = Record<string, unknown>
> = [method: Method, fingerprintMethod: string, fields: Fields, operationId?: string]

/** The method's own params; the envelope is added here. */
export type StructuredAgentSessionWriteFields<Method extends StructuredAgentSessionWriteMethod> =
  Omit<RpcSendParams<Method>, 'envelope'>

type CheckedWriteArgs<Method extends StructuredAgentSessionWriteMethod> = WriteArgs<
  Method,
  StructuredAgentSessionWriteFields<Method>
>

export type StructuredAgentSessionWrite = <Method extends StructuredAgentSessionWriteMethod>(
  ...args: CheckedWriteArgs<Method>
) => Promise<StructuredAgentSessionWriteOutcome<StructuredAgentSessionWriteValue<Method>>>

/** A write whose failure is shown as a toast; the control that sent it is the way to try again. */
export type StructuredAgentSessionMutate = <Method extends StructuredAgentSessionWriteMethod>(
  ...args: CheckedWriteArgs<Method>
) => Promise<StructuredAgentSessionWriteValue<Method> | null>

export type StructuredAgentSessionAction = {
  target: RuntimeClientTarget
  /** The runtime this action's writes name. */
  fence: number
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
  // Kept with the chat tab: a view released mid-Stop joins the Stop already sent rather than sending another.
  const inFlightStops = useNativeChatViewRef(
    'inflight-stops',
    new Map<string, Promise<ExecutionResult<unknown>>>()
  )
  const presentation = useRef<object | null>(null)
  const hostKey = structuredAgentSessionHostKey(target)
  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      presentation.current = enabled ? {} : null
      return () => {
        presentation.current = null
      }
    }, [enabled, hostKey, sessionId])
  )
  const capturePresentation = useCallback(() => {
    const visit = presentation.current
    return () => visit !== null && presentation.current === visit
  }, [])

  const send = useCallback(
    async <Method extends StructuredAgentSessionWriteMethod>(
      method: Method,
      fingerprintMethod: string,
      fields: Record<string, unknown>,
      /** The fence when the press happened, read before any await, so a write never retargets. */
      pressedFence: number,
      operationId?: string
    ): Promise<ExecutionResult<StructuredAgentSessionWriteValue<Method>>> => {
      let result: AgentSessionMutationResult<StructuredAgentSessionWriteValue<Method>>
      try {
        // The fields were checked against the method where `write` or `mutate` was called.
        result = await callStructuredAgentSession<
          AgentSessionMutationResult<StructuredAgentSessionWriteValue<Method>>
        >(target, method, {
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
    if (!enabled || presentation.current === null || pressedFence === null) {
      return null
    }
    const isCurrent = capturePresentation()
    const execute = async <Method extends StructuredAgentSessionWriteMethod>(
      method: Method,
      fingerprintMethod: string,
      fields: Record<string, unknown>,
      operationId?: string
    ): Promise<ExecutionResult<StructuredAgentSessionWriteValue<Method>>> => {
      if (
        !structuredAgentSessionStopIsJoinable(fingerprintMethod, fields) ||
        (await supportsStructuredAgentSessionQuietRepeatedStop(target))
      ) {
        return send(method, fingerprintMethod, fields, pressedFence, operationId)
      }
      // Older hosts lack quiet repeated Stops; retain joining until none remain supported. Only within one fence: a
      // Stop pressed after the runtime moved on must reach the new runtime.
      const key = `${hostKey}:${sessionId}:${pressedFence}:${method}:${JSON.stringify(fields)}`
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the key names the method and fields, so the joined promise is this very call and settles to its value.
      return joinStructuredAgentSessionStop(inFlightStops.current, key, () =>
        send(method, fingerprintMethod, fields, pressedFence)
      ) as Promise<ExecutionResult<StructuredAgentSessionWriteValue<Method>>>
    }
    const mutate: StructuredAgentSessionMutate = async <
      Method extends StructuredAgentSessionWriteMethod
    >(
      ...writeArgs: WriteArgs<Method>
    ) => {
      const outcome = await execute(...writeArgs)
      if (outcome.kind === 'not-done' && isCurrent()) {
        const report = outcome.reportFailure
        outcome.reportFailure = undefined
        report?.(outcome.notice)
      }
      return outcome.kind === 'done' ? outcome.value : null
    }
    return { target, fence: pressedFence, write: execute, mutate }
  }, [capturePresentation, enabled, hostKey, inFlightStops, send, sessionId, stateRef, target])

  const write = useCallback(
    async <Method extends StructuredAgentSessionWriteMethod>(
      ...writeArgs: CheckedWriteArgs<Method>
    ): Promise<StructuredAgentSessionWriteOutcome<StructuredAgentSessionWriteValue<Method>>> =>
      admit()?.write(...writeArgs) ?? { kind: 'dropped' },
    [admit]
  )
  const mutate = useCallback(
    async <Method extends StructuredAgentSessionWriteMethod>(
      ...writeArgs: CheckedWriteArgs<Method>
    ): Promise<StructuredAgentSessionWriteValue<Method> | null> =>
      admit()?.mutate(...writeArgs) ?? null,
    [admit]
  )

  return { write, mutate, admit, capturePresentation }
}
