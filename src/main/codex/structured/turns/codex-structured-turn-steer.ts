import { refuseLiveInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import {
  activeCodexTurnModel,
  hasCodexAudioBlocks,
  refuseCodexAudioInput,
  requestedCodexTurnModel,
  verifyCodexAudioModel
} from './codex-structured-audio-capability'
import { checkDispatchAuthority } from './codex-structured-dispatch-authority'
import { turnInputFor } from './codex-structured-message-options'
import { waitForCodexTurnEnd } from './codex-structured-turn-open-wait'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { isCodexAppServerUnsupportedError } from '../../app-server/codex-app-server-session'

/** Explicit steering avoids pre-0.148 turn/start replies naming nonexistent turns; overrides wait for a start. */
export async function steerCodexTurn(
  host: CodexTurnHost,
  expectedTurnId: string,
  input: {
    clientMessageId: string
    liveTurnId?: string
    body: AgentJournalMessageItem
    turnOptions?: Readonly<Record<string, string>>
    executionOptions?: AgentSessionExecutionOptions
    timeoutMs?: number
    signal?: AbortSignal
    isCurrent?: () => boolean
    onReply?: () => void
    admitFreshInput?: StructuredAgentSessionAdmitFreshInput
    mcpAppContext?: string
  }
): Promise<{ turnId: string | null; via: 'steer' } | null> {
  try {
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    const hasAudio = hasCodexAudioBlocks(input.body)
    let verifiedAudioModel: string | undefined
    if (hasAudio) {
      const expectedModel = activeCodexTurnModel(host, expectedTurnId)
      const requestedModel = requestedCodexTurnModel(host, input)
      if (!expectedModel || (requestedModel !== undefined && requestedModel !== expectedModel)) {
        refuseCodexAudioInput(host, input.clientMessageId)
      }
      verifiedAudioModel = await verifyCodexAudioModel(host, expectedModel, {
        clientMessageId: input.clientMessageId,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
        isCurrent: input.isCurrent
      })
    }
    const enqueue = (mode: Parameters<Parameters<StructuredAgentSessionAdmitFreshInput>[0]>[0]) => {
      const state = host.permissions
      if (state && mode !== (state.appliedMode ?? state.acquiredMode)) {
        return { kind: 'acquire' as const, reason: 'permission' as const }
      }
      checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
      if (
        input.liveTurnId !== undefined &&
        (!host.activeTurnIds?.has(expectedTurnId) || host.abortedTurnIds?.has(expectedTurnId))
      ) {
        refuseLiveInput()
      }
      if (hasAudio) {
        const liveModel = activeCodexTurnModel(host, expectedTurnId)
        const liveRequested = requestedCodexTurnModel(host, input)
        if (
          !liveModel ||
          liveModel !== verifiedAudioModel ||
          (liveRequested !== undefined && liveRequested !== liveModel)
        ) {
          refuseCodexAudioInput(host, input.clientMessageId)
        }
      }
      const turnInput = turnInputFor(host, input.body, input.mcpAppContext)
      host.dispatchEchoes.expect(input.clientMessageId, host.threadId, 'steer', expectedTurnId)
      return {
        kind: 'sent' as const,
        response: host.connection.request(
          'turn/steer',
          {
            threadId: host.threadId,
            expectedTurnId,
            clientUserMessageId: input.clientMessageId,
            input: turnInput
          },
          { timeoutMs: input.timeoutMs, onReply: input.onReply }
        )
      }
    }
    const admission = input.admitFreshInput
      ? await input.admitFreshInput(enqueue, input.signal, 'steer')
      : enqueue(host.permissions?.appliedMode ?? host.permissions?.acquiredMode ?? 'ask')
    if (admission.kind !== 'sent') {
      host.dispatchEchoes.disarm(input.clientMessageId)
      throw new StructuredAgentSessionInputNotAdmitted(
        undefined,
        admission.kind === 'acquire' ? admission.reason : 'permission'
      )
    }
    const answer = await admission.response
    return { turnId: readCodexTurnId(answer), via: 'steer' }
  } catch (error) {
    if (error instanceof StructuredAgentSessionInputNotAdmitted) {
      host.dispatchEchoes.disarm(input.clientMessageId)
      throw error
    }
    if (input.liveTurnId !== undefined) {
      throw error
    }
    if (isCodexAppServerRequestError(error)) {
      const info = readRecord(readRecord(error.data).codexErrorInfo)
      if (readRecord(info.activeTurnNotSteerable).turnKind === 'compact') {
        // Codex refuses turn/start too for the whole compact task, so the send waits for it to end.
        await waitForCodexTurnEnd(host, expectedTurnId, input.signal).catch(() => undefined)
        checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
      }
      return null
    }
    if (isCodexAppServerUnsupportedError(error)) {
      return null
    }
    throw error
  }
}
