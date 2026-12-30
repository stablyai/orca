import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  abortSignalReason,
  isAbortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import { errorMessage } from '#shared/errors/error-message'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  commitInputDecision,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  assertLiveInputTurn,
  MAX_INPUT_PREPARATION_PASSES,
  refuseLiveInput,
  refuseUnstableInput,
  type StructuredAgentSessionDispatchInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  ZcodeAppServerRequestError,
  ZcodeAppServerUnwrittenError
} from '../../app-server/zcode-app-server-errors'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'
import type { ZcodeSessionInstructions } from '../launch/zcode-structured-instructions'
import type { ZcodeModeWriteQueue } from '../options/zcode-mode-write-queue'
import type { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import type { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import type { ZcodeInputIdentity } from '../timeline/zcode-timeline-translator'
import { formatZcodeUserMessage } from './zcode-message-format'
import { resolveZcodeV4SendAttachments } from './zcode-v4-attachments'

const DISPATCH_TIMEOUT_MS = 30_000
const OPTION_TIMEOUT_MS = 15_000

/** The message could not be prepared, so none of it was sent. */
class ZcodeTurnNotSentError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
  }
}

async function beforeSending<T>(signal: AbortSignal | undefined, step: Promise<T>): Promise<T> {
  try {
    return await step
  } catch (error) {
    throw isAbortSignalReason(signal, error) ? error : new ZcodeTurnNotSentError(error)
  }
}

export function rejectedZcodeDispatch(message: string, extra: { neverReachedAgent?: true } = {}) {
  const fact = agentSessionFailureFact('providerRejected', {
    detail: providerDiagnostic(message, 'person'),
    ...extra
  })
  return {
    state: 'rejected' as const,
    ...agentSessionFailureWords(fact, { surface: 'rejection' })
  }
}

async function applyDispatchExecutionOptions(input: ZcodeTurn): Promise<void> {
  const { connection, providerSessionId, options, dispatch, modeWrites } = input
  const execOpts = dispatch.executionOptions
  if (!execOpts) {
    return
  }
  dispatch.onInputPreparation?.()
  if (execOpts.model && execOpts.model !== options.activeModel) {
    await options.writeOption(
      connection,
      providerSessionId,
      'model',
      execOpts.model,
      OPTION_TIMEOUT_MS,
      dispatch.signal
    )
    // Now, as a later write or the send can still fail with the model already switched.
    input.onModelSwitched()
  }
  if (execOpts.effort) {
    await options.writeOption(
      connection,
      providerSessionId,
      'effort',
      execOpts.effort,
      OPTION_TIMEOUT_MS,
      dispatch.signal
    )
  }
  if (execOpts.interactionMode) {
    const mode = execOpts.interactionMode
    const write = () =>
      options.writeOption(
        connection,
        providerSessionId,
        'interactionMode',
        mode,
        OPTION_TIMEOUT_MS,
        dispatch.signal
      )
    await (modeWrites ? modeWrites.enqueue(write, dispatch.signal) : write())
  }
  dispatch.onExecutionSnapshot?.()
}

type ZcodeTurn = {
  instructions?: ZcodeSessionInstructions
  connection: ZcodeAppServerConnection
  providerSessionId: string
  workspacePath: string
  options: ZcodeStructuredOptions
  lane: ZcodeStructuredLane
  dispatch: StructuredAgentSessionDispatchInput
  modeWrites?: ZcodeModeWriteQueue
  onModelSwitched: () => void
}

async function prepareZcodeTurn(
  input: ZcodeTurn,
  body: StructuredAgentSessionDispatchInput['body']
) {
  const { connection, providerSessionId, workspacePath, dispatch, options } = input
  const context = input.instructions?.signal
  const { content, attachments } = await formatZcodeUserMessage(body)
  const workspace = { workspaceKey: `local:${workspacePath}`, workspacePath }
  const useV4 = options.modes.needsPlanSync
  const staged =
    useV4 && attachments.length
      ? await resolveZcodeV4SendAttachments({
          connection,
          workspace,
          providerSessionId,
          attachments,
          timeoutMs: DISPATCH_TIMEOUT_MS,
          signal: dispatch.signal
        })
      : []
  return { body, context, providerSessionId, content, attachments, workspace, useV4, staged }
}

function zcodeTurnWriter(
  input: ZcodeTurn,
  prepared: Awaited<ReturnType<typeof prepareZcodeTurn>>,
  identity: ZcodeInputIdentity,
  mode: string,
  planEnabled: boolean,
  prefix: string
) {
  const { connection, providerSessionId, dispatch, options, lane } = input
  const { attachments, workspace, useV4, staged } = prepared
  const content = prefix + prepared.content
  const targetModel = dispatch.executionOptions?.model ?? options.activeModel
  const selection = targetModel
    ? options.buildModelSelection(targetModel, dispatch.executionOptions?.effort)
    : null
  const model = selection ? { modelSelection: selection } : {}
  const requestOptions = {
    timeoutMs: DISPATCH_TIMEOUT_MS,
    signal: dispatch.signal,
    abortBeforeWriteOnly: true as const,
    invalidateBeforeWrite: prepared.context,
    onWrite: () => {
      input.instructions?.markWritten(identity)
      lane.translator.beginSend(identity, content, dispatch.requestedAt ?? Date.now())
    }
  }
  return () => {
    input.instructions?.beginDelivery(identity)
    if (!useV4) {
      return connection.request(
        'session/send',
        {
          sessionId: providerSessionId,
          content,
          ...(attachments.length ? { attachments } : {}),
          ...model
        },
        requestOptions
      )
    }

    // Only sendText can apply 4.2's separate Plan flag and the message atomically.
    return connection.request(
      'v4/command',
      {
        workspace,
        commandId: randomUUID(),
        clientId: 'orca',
        sessionId: providerSessionId,
        type: 'sendText',
        issuedAt: Date.now(),
        payload: {
          text: content,
          ...(staged.length ? { attachments: staged } : {}),
          mode,
          planEnabled,
          ...model
        }
      },
      requestOptions
    )
  }
}

async function admitZcodeTurn(input: ZcodeTurn, identity: ZcodeInputIdentity) {
  const { connection, lane, dispatch, options, modeWrites } = input
  let body = dispatch.body
  let previous: Awaited<ReturnType<typeof prepareZcodeTurn>> | undefined
  for (let attempt = 0; attempt < MAX_INPUT_PREPARATION_PASSES; attempt += 1) {
    // Wait outside host ordering until a matching event or reply confirms the first input.
    const pending = input.instructions?.pendingBefore(identity)
    if (pending) {
      await waitForPromiseWithSignal(pending, dispatch.signal)
    }
    throwIfSignalAborted(dispatch.signal)
    assertLiveInputTurn(dispatch.liveTurnId, lane.openTurnId)
    const prepared =
      previous?.body === body &&
      previous.useV4 === options.modes.needsPlanSync &&
      previous.context === input.instructions?.signal &&
      previous.providerSessionId === input.providerSessionId
        ? previous
        : await beforeSending(dispatch.signal, prepareZcodeTurn(input, body))
    previous = prepared
    const { context } = prepared
    const writing = connection.pendingWrite
    if (writing) {
      const { signal } = dispatch
      await sharedPromiseSettlementWaiters(writing).wait({
        signal,
        createAbortError: signal ? () => abortSignalReason(signal) : undefined,
        timeoutMs: DISPATCH_TIMEOUT_MS,
        createTimeoutError: () =>
          new StructuredAgentSessionInputNotAdmitted({
            state: 'rejected',
            ...agentSessionFailureWords(
              agentSessionFailureFact('writeFailed', { neverReachedAgent: true }),
              {
                surface: 'rejection'
              }
            )
          })
      })
    }
    await modeWrites?.waitForTurn(OPTION_TIMEOUT_MS, dispatch.signal)
    let sentPlan: boolean | undefined
    const enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (
      mode,
      _inheritRunning,
      updated
    ) => {
      const requestedMode = dispatch.executionOptions?.interactionMode
      const { baseMode, isPlan } = options.modes
      const prefix = input.instructions?.prefix ?? ''
      const check = (updatedBody?: typeof body) => {
        throwIfSignalAborted(dispatch.signal)
        assertLiveInputTurn(dispatch.liveTurnId, lane.openTurnId)
        if (connection.closed || (dispatch.isCurrent && !dispatch.isCurrent())) {
          throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
        }
        if (updatedBody && !isDeepStrictEqual(updatedBody.blocks, body.blocks)) {
          body = updatedBody
          return { kind: 'prepare' } as const
        }
        if (modeWrites?.pending) {
          return { kind: 'prepare' } as const
        }
        if (
          (requestedMode !== undefined && (requestedMode === 'plan') !== options.modes.isPlan) ||
          isPlan !== options.modes.isPlan ||
          baseMode !== options.modes.baseMode
        ) {
          refuseLiveInput()
        }
        if (prepared.useV4 !== options.modes.needsPlanSync) {
          return { kind: 'prepare' } as const
        }
        if (modeWrites && !modeWrites.canSend(mode)) {
          return { kind: 'acquire', reason: 'permission' } as const
        }
        if (
          connection.pendingWrite ||
          context?.aborted ||
          input.instructions?.pendingBefore(identity) ||
          prefix !== (input.instructions?.prefix ?? '')
        ) {
          return { kind: 'prepare' } as const
        }
        return undefined
      }
      const deferred = check(updated)
      if (deferred) {
        return deferred
      }
      sentPlan = prepared.useV4 ? isPlan : undefined
      return {
        kind: 'write',
        canWrite: () => !check(),
        send: zcodeTurnWriter(input, prepared, identity, baseMode, isPlan, prefix)
      }
    }
    const admission = dispatch.admitFreshInput
      ? await dispatch.admitFreshInput(
          enqueue,
          dispatch.signal,
          dispatch.liveTurnId !== undefined || lane.openTurnId ? 'steer' : 'fresh'
        )
      : commitInputDecision(enqueue('own', false))
    if (admission.kind === 'sent') {
      try {
        const response = asRecord(await admission.response)
        return { state: 'received' as const, response, sentPlan }
      } catch (error) {
        // Only a provably unwritten frame with obsolete instructions can be rebuilt.
        if (
          error instanceof ZcodeAppServerUnwrittenError &&
          isAbortSignalReason(context, error.cause)
        ) {
          continue
        }
        if (
          isAbortSignalReason(dispatch.signal, error) ||
          error instanceof ZcodeAppServerRequestError ||
          error instanceof ZcodeAppServerUnwrittenError
        ) {
          throw error
        }
        return { state: 'unknown' as const, reason: errorMessage(error) }
      }
    }
    if (admission.kind === 'acquire') {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason ?? 'permission')
    }
  }
  refuseUnstableInput()
}

export async function dispatchZcodeTurn(input: ZcodeTurn): Promise<AgentSessionDispatchOutcome> {
  const { providerSessionId, options, lane, dispatch, modeWrites } = input
  const identity: ZcodeInputIdentity = {
    clientMessageId: dispatch.clientMessageId,
    providerMessageId: null
  }
  let confirmed = false
  try {
    await modeWrites?.waitForTurn(OPTION_TIMEOUT_MS, dispatch.signal)
    throwIfSignalAborted(dispatch.signal)
    assertLiveInputTurn(dispatch.liveTurnId, lane.openTurnId)
    await beforeSending(dispatch.signal, applyDispatchExecutionOptions(input))
    await dispatch.beforeDispatch?.()
    const sent = await admitZcodeTurn(input, identity)
    if (sent.state === 'unknown') {
      return sent
    }
    const { response } = sent
    if (sent.sentPlan !== undefined) {
      if (
        response &&
        ['failed', 'rejected', 'stale', 'noop'].includes(readString(response.status) ?? '')
      ) {
        lane.translator.forgetSend(dispatch.clientMessageId)
        return rejectedZcodeDispatch(
          readString(response.message) ??
            readString(response.reasonCode) ??
            'ZCode rejected command'
        )
      }
      if (response?.status !== 'accepted') {
        return { state: 'unknown', reason: 'ZCode did not confirm accepting the command' }
      }
      options.modes.clearPlanSync(sent.sentPlan)
    }
    confirmed = true
    const providerMsgId =
      readString(response?.messageId) ??
      readString(response?.inputId) ??
      readString(asRecord(response?.input)?.messageId) ??
      identity.providerMessageId

    if (providerMsgId) {
      return {
        state: 'accepted',
        providerIdentity: {
          provider: 'zcode',
          sessionId: providerSessionId,
          uuid: providerMsgId
        }
      }
    }
    return { state: 'admitted' }
  } catch (error) {
    if (
      isAbortSignalReason(dispatch.signal, error) ||
      error instanceof StructuredAgentSessionInputNotAdmitted
    ) {
      lane.translator.forgetSend(dispatch.clientMessageId)
      throw error
    }
    lane.translator.forgetSend(dispatch.clientMessageId)
    return rejectedZcodeDispatch(
      errorMessage(error),
      error instanceof ZcodeTurnNotSentError ? { neverReachedAgent: true } : {}
    )
  } finally {
    input.instructions?.finishDelivery(identity, confirmed)
  }
}
