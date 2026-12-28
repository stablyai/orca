import { randomUUID } from 'node:crypto'
import { isAbortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { errorMessage } from '#shared/errors/error-message'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionDispatchOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionDispatchInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  ZcodeAppServerExitError,
  ZcodeAppServerTimeoutError
} from '../../app-server/zcode-app-server-errors'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'
import type { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import type { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import { formatZcodeUserMessage, type ZcodeSendAttachment } from './zcode-message-format'
import { resolveZcodeV4SendAttachments } from './zcode-v4-attachments'

const DISPATCH_TIMEOUT_MS = 30_000
const OPTION_TIMEOUT_MS = 15_000

const isMethodNotFound = (error: unknown): boolean =>
  error instanceof Error && /method not found|-32601/iu.test(error.message)

const isDeferredSessionFkError = (message: string | undefined): boolean =>
  typeof message === 'string' && /FOREIGN KEY constraint failed/iu.test(message)

/** Error raised before the turn itself is transmitted to ZCode, so rejection is certain. */
class ZcodePreTransmitError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
  }
}

/** Normalized dispatch abort raised before the turn is transmitted to ZCode. */
class ZcodePreTransmitAbortError extends Error {
  constructor(readonly reason: unknown) {
    super(errorMessage(reason), { cause: reason })
  }
}

export function rejectedZcodeDispatch(message: string) {
  const fact = agentSessionFailureFact('providerRejected', {
    detail: providerDiagnostic(message, 'person')
  })
  return {
    state: 'rejected' as const,
    ...agentSessionFailureWords(fact, { surface: 'rejection' })
  }
}

async function applyDispatchExecutionOptions(
  connection: ZcodeAppServerConnection,
  providerSessionId: string,
  options: ZcodeStructuredOptions,
  dispatch: StructuredAgentSessionDispatchInput,
  writeInteractionMode?: (mode: string, signal?: AbortSignal) => Promise<Record<string, string>>
): Promise<void> {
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
      OPTION_TIMEOUT_MS
    )
  }
  if (execOpts.effort) {
    await options.writeOption(
      connection,
      providerSessionId,
      'effort',
      execOpts.effort,
      OPTION_TIMEOUT_MS
    )
  }
  if (execOpts.interactionMode) {
    await (writeInteractionMode
      ? writeInteractionMode(execOpts.interactionMode, dispatch.signal)
      : options.writeOption(
          connection,
          providerSessionId,
          'interactionMode',
          execOpts.interactionMode,
          OPTION_TIMEOUT_MS
        ))
  }
  dispatch.onExecutionSnapshot?.()
}

async function sendZcodeTurnPayload(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  workspacePath: string
  options: ZcodeStructuredOptions
  content: string
  attachments: readonly ZcodeSendAttachment[]
  selection: ReturnType<ZcodeStructuredOptions['buildModelSelection']>
  awaitPermissionMode?: (signal?: AbortSignal) => Promise<void>
  signal?: AbortSignal
}): Promise<Record<string, unknown>> {
  const {
    connection,
    providerSessionId,
    workspacePath,
    options,
    content,
    attachments,
    selection,
    awaitPermissionMode,
    signal
  } = input
  const waitPermissionBeforeTransmit = async (): Promise<void> => {
    if (!awaitPermissionMode) {
      return
    }
    try {
      await awaitPermissionMode(signal)
    } catch (error) {
      if (isAbortSignalReason(signal, error)) {
        throw new ZcodePreTransmitAbortError(error)
      }
      throw new ZcodePreTransmitError(error)
    }
  }
  const sendLegacy = async () => {
    await waitPermissionBeforeTransmit()
    return connection.request<Record<string, unknown>>(
      'session/send',
      {
        sessionId: providerSessionId,
        content,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(selection ? { modelSelection: selection } : {})
      },
      { timeoutMs: DISPATCH_TIMEOUT_MS, signal }
    )
  }

  await waitPermissionBeforeTransmit()
  if (!options.modes.needsPlanSync) {
    return sendLegacy()
  }

  // ZCode 4.2+ decouples planEnabled from mode; session/setMode alone cannot toggle planEnabled on an
  // already-open session, whereas v4/command sendText applies mode, planEnabled, and attachments atomically.
  const workspace = {
    workspaceKey: `local:${workspacePath}`,
    workspacePath
  }
  let v4Attachments: Awaited<ReturnType<typeof resolveZcodeV4SendAttachments>> = []
  if (attachments.length > 0) {
    try {
      v4Attachments = await resolveZcodeV4SendAttachments({
        connection,
        workspace,
        providerSessionId,
        attachments,
        timeoutMs: DISPATCH_TIMEOUT_MS,
        signal
      })
    } catch (err) {
      // Only fall back for this turn; missing v4/attachment/* does not mean v4/command is absent.
      if (
        isMethodNotFound(err) ||
        (err instanceof Error && isDeferredSessionFkError(err.message))
      ) {
        return sendLegacy()
      }
      // Attachment staging failed before v4/command was ever sent, so the prompt was not transmitted.
      throw new ZcodePreTransmitError(err)
    }
    // Re-check after attachment staging so a downgrade picked during upload settles before send.
    await waitPermissionBeforeTransmit()
  }

  let fallbackToLegacy = false
  try {
    const response = await connection.request<Record<string, unknown>>(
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
          ...(v4Attachments.length > 0 ? { attachments: v4Attachments } : {}),
          mode: options.modes.baseMode,
          planEnabled: options.modes.isPlan,
          ...(selection ? { modelSelection: selection } : {})
        }
      },
      { timeoutMs: DISPATCH_TIMEOUT_MS, signal }
    )
    const v4Status = readString(response?.status)
    if (v4Status === 'failed' || v4Status === 'rejected') {
      const v4Message = readString(response?.message) ?? readString(response?.reasonCode)
      // Fresh deferred sessions have no SQLite row until the first session/send persists them.
      if (v4Status === 'failed' && isDeferredSessionFkError(v4Message)) {
        fallbackToLegacy = true
      } else {
        throw new Error(v4Message ?? 'ZCode rejected command')
      }
    } else {
      options.modes.clearPlanSync()
      return response
    }
  } catch (err) {
    // Older ZCode runtimes without v4/command fall back transparently to session/send.
    if (isMethodNotFound(err)) {
      options.modes.markV4Unsupported()
      fallbackToLegacy = true
    } else if (err instanceof Error && isDeferredSessionFkError(err.message)) {
      fallbackToLegacy = true
    } else {
      throw err
    }
  }
  if (fallbackToLegacy) {
    return sendLegacy()
  }
  throw new Error('ZCode v4/command completed without a response')
}

export async function dispatchZcodeTurn(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  workspacePath: string
  options: ZcodeStructuredOptions
  lane: ZcodeStructuredLane
  dispatch: StructuredAgentSessionDispatchInput
  awaitPermissionMode?: (signal?: AbortSignal) => Promise<void>
  writeInteractionMode?: (mode: string, signal?: AbortSignal) => Promise<Record<string, string>>
}): Promise<AgentSessionDispatchOutcome> {
  const {
    connection,
    providerSessionId,
    workspacePath,
    options,
    lane,
    dispatch,
    awaitPermissionMode,
    writeInteractionMode
  } = input
  const waitPermission = async (): Promise<AgentSessionDispatchOutcome | null> => {
    if (!awaitPermissionMode) {
      return null
    }
    try {
      await awaitPermissionMode(dispatch.signal)
      return null
    } catch (error) {
      if (isAbortSignalReason(dispatch.signal, error)) {
        throw error
      }
      return rejectedZcodeDispatch(errorMessage(error))
    }
  }

  const preWaitRejected = await waitPermission()
  if (preWaitRejected) {
    return preWaitRejected
  }

  await applyDispatchExecutionOptions(
    connection,
    providerSessionId,
    options,
    dispatch,
    writeInteractionMode
  )

  if (dispatch.beforeDispatch) {
    await dispatch.beforeDispatch()
  }
  const postWaitRejected = await waitPermission()
  if (postWaitRejected) {
    return postWaitRejected
  }
  if (dispatch.isCurrent && !dispatch.isCurrent()) {
    return rejectedZcodeDispatch('Session superseded before dispatch')
  }

  let formatted: Awaited<ReturnType<typeof formatZcodeUserMessage>>
  try {
    formatted = await formatZcodeUserMessage(dispatch.body)
  } catch (error) {
    return rejectedZcodeDispatch(errorMessage(error))
  }
  const { content, attachments } = formatted
  const requestedAt = dispatch.requestedAt ?? Date.now()
  lane.translator.beginSend(dispatch.clientMessageId, content, requestedAt)

  const targetModel = dispatch.executionOptions?.model ?? options.activeModel
  const selection = targetModel
    ? options.buildModelSelection(targetModel, dispatch.executionOptions?.effort)
    : null

  try {
    const response = await sendZcodeTurnPayload({
      connection,
      providerSessionId,
      workspacePath,
      options,
      content,
      attachments,
      selection,
      awaitPermissionMode,
      signal: dispatch.signal
    })
    const providerMsgId =
      readString(response?.messageId) ??
      readString(response?.inputId) ??
      readString(asRecord(response?.input)?.messageId) ??
      lane.translator.inputMessageIdOf(lane.translator.currentTurnKey)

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
    if (error instanceof ZcodePreTransmitAbortError) {
      lane.translator.forgetSend(dispatch.clientMessageId)
      throw error.reason
    }
    // A timeout or transport drop after writing does not prove ZCode refused the message.
    if (
      !(error instanceof ZcodePreTransmitError) &&
      (error instanceof ZcodeAppServerTimeoutError || error instanceof ZcodeAppServerExitError)
    ) {
      return { state: 'unknown', reason: errorMessage(error) }
    }
    lane.translator.forgetSend(dispatch.clientMessageId)
    return rejectedZcodeDispatch(errorMessage(error))
  }
}
