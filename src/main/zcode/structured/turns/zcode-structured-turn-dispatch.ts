import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isAbortSignalReason, throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { errorMessage } from '#shared/errors/error-message'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  assertLiveInputTurn,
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
import type { ZcodeModeWriteQueue } from '../options/zcode-mode-write-queue'
import type { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import type { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import type { ZcodeInputIdentity } from '../timeline/zcode-timeline-translator'
import { formatZcodeUserMessage } from './zcode-message-format'
import { resolveZcodeV4SendAttachments } from './zcode-v4-attachments'

const DISPATCH_TIMEOUT_MS = 30_000
const OPTION_TIMEOUT_MS = 15_000

export function rejectedZcodeDispatch(message: string) {
  const fact = agentSessionFailureFact('providerRejected', {
    detail: providerDiagnostic(message, 'person')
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
  getInstructions?: () => string | undefined
  connection: ZcodeAppServerConnection
  providerSessionId: string
  workspacePath: string
  options: ZcodeStructuredOptions
  lane: ZcodeStructuredLane
  dispatch: StructuredAgentSessionDispatchInput
  modeWrites?: ZcodeModeWriteQueue
}

async function prepareZcodeTurn(
  input: ZcodeTurn,
  body: StructuredAgentSessionDispatchInput['body']
) {
  const { connection, providerSessionId, workspacePath, dispatch, options } = input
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
  return { content, attachments, workspace, useV4, staged }
}

function sendZcodeTurn(input: ZcodeTurn, prepared: Awaited<ReturnType<typeof prepareZcodeTurn>>) {
  const { connection, providerSessionId, dispatch, options } = input
  const { content, attachments, workspace, useV4, staged } = prepared
  const targetModel = dispatch.executionOptions?.model ?? options.activeModel
  const selection = targetModel
    ? options.buildModelSelection(targetModel, dispatch.executionOptions?.effort)
    : null
  const model = selection ? { modelSelection: selection } : {}
  const requestOptions = {
    timeoutMs: DISPATCH_TIMEOUT_MS,
    signal: dispatch.signal,
    abortBeforeWriteOnly: true as const
  }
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
        mode: options.modes.baseMode,
        planEnabled: options.modes.isPlan,
        ...model
      }
    },
    requestOptions
  )
}

async function admitZcodeTurn(input: ZcodeTurn) {
  const { connection, lane, dispatch, options, modeWrites } = input
  // Events and RPC replies can arrive in either order, including during an overlapping steer.
  const identity: ZcodeInputIdentity = {
    clientMessageId: dispatch.clientMessageId,
    providerMessageId: null
  }
  let body = dispatch.body
  for (let attempt = 0; attempt < 8; attempt += 1) {
    throwIfSignalAborted(dispatch.signal)
    assertLiveInputTurn(dispatch.liveTurnId, lane.openTurnId)
    const prepared = await prepareZcodeTurn(input, body)
    await modeWrites?.waitForTurn(OPTION_TIMEOUT_MS, dispatch.signal)
    let sentPlan: boolean | undefined
    const enqueue: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (
      mode,
      _inheritRunning,
      updated
    ) => {
      throwIfSignalAborted(dispatch.signal)
      assertLiveInputTurn(dispatch.liveTurnId, lane.openTurnId)
      if (connection.closed || (dispatch.isCurrent && !dispatch.isCurrent())) {
        throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
      }
      if (updated && !isDeepStrictEqual(updated.blocks, body.blocks)) {
        body = updated
        return { kind: 'prepare' }
      }
      if (prepared.useV4 !== options.modes.needsPlanSync || modeWrites?.pending) {
        return { kind: 'prepare' }
      }
      if (modeWrites && !modeWrites.canSend(mode)) {
        return { kind: 'acquire', reason: 'permission' }
      }
      const content = (input.getInstructions?.() ?? '') + prepared.content
      lane.translator.beginSend(identity, content, dispatch.requestedAt ?? Date.now())
      sentPlan = prepared.useV4 ? options.modes.isPlan : undefined
      const response = sendZcodeTurn(input, { ...prepared, content })
      void response.catch(() => {})
      return { kind: 'sent', response }
    }
    const admission = dispatch.admitFreshInput
      ? await dispatch.admitFreshInput(
          enqueue,
          dispatch.signal,
          dispatch.liveTurnId !== undefined || lane.openTurnId ? 'steer' : 'fresh'
        )
      : enqueue('own', false)
    if (admission.kind === 'sent') {
      return { response: admission.response, sentPlan, identity }
    }
    if (admission.kind === 'acquire') {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason ?? 'permission')
    }
  }
  throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
}

export async function dispatchZcodeTurn(input: ZcodeTurn): Promise<AgentSessionDispatchOutcome> {
  const { providerSessionId, options, lane, dispatch, modeWrites } = input
  let sent: Awaited<ReturnType<typeof admitZcodeTurn>> | undefined
  try {
    await modeWrites?.waitForTurn(OPTION_TIMEOUT_MS, dispatch.signal)
    throwIfSignalAborted(dispatch.signal)
    assertLiveInputTurn(dispatch.liveTurnId, lane.openTurnId)
    await applyDispatchExecutionOptions(input)
    await dispatch.beforeDispatch?.()
    sent = await admitZcodeTurn(input)
    const response = asRecord(await sent.response)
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
    const providerMsgId =
      readString(response?.messageId) ??
      readString(response?.inputId) ??
      readString(asRecord(response?.input)?.messageId) ??
      sent.identity.providerMessageId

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
    // A lost response after write never authorizes replay.
    if (
      sent &&
      !(
        error instanceof ZcodeAppServerRequestError || error instanceof ZcodeAppServerUnwrittenError
      )
    ) {
      return { state: 'unknown', reason: errorMessage(error) }
    }
    lane.translator.forgetSend(dispatch.clientMessageId)
    return rejectedZcodeDispatch(errorMessage(error))
  }
}
