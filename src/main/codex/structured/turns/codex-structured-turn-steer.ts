import { refuseLiveInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { CodexDispatchSkillRefresh, CodexTurnHost } from './codex-structured-turn-contract'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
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
    timeoutMs?: number
    signal?: AbortSignal
    isCurrent?: () => boolean
    onReply?: () => void
    admitFreshInput?: StructuredAgentSessionAdmitFreshInput
    mcpAppContext?: string
    skillRefresh?: CodexDispatchSkillRefresh
  }
): Promise<{ turnId: string | null; via: 'steer' } | null> {
  try {
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
    let unsteerable = false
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
      if (
        input.liveTurnId === undefined &&
        ((host.activeTurnIds !== undefined && !host.activeTurnIds.has(expectedTurnId)) ||
          host.abortedTurnIds?.has(expectedTurnId))
      ) {
        unsteerable = true
        return { kind: 'prepare' as const }
      }
      // A skills/changed after preparation is refreshed outside the host lock, then rechecked here.
      if (input.skillRefresh?.needsRefresh(input.body)) {
        return { kind: 'prepare' as const }
      }
      host.dispatchEchoes.expect(input.clientMessageId, host.threadId, 'steer', expectedTurnId)
      return {
        kind: 'sent' as const,
        response: host.connection.request(
          'turn/steer',
          {
            threadId: host.threadId,
            expectedTurnId,
            clientUserMessageId: input.clientMessageId,
            input: turnInputFor(host, input.body, input.mcpAppContext)
          },
          { timeoutMs: input.timeoutMs, onReply: input.onReply }
        )
      }
    }
    const admit = () =>
      input.admitFreshInput
        ? input.admitFreshInput(enqueue, input.signal, 'steer')
        : enqueue(host.permissions?.appliedMode ?? host.permissions?.acquiredMode ?? 'ask')
    let admission = await admit()
    while (admission.kind === 'prepare' && !unsteerable && input.skillRefresh) {
      await input.skillRefresh.refresh().catch((error: unknown) => {
        // An abort during discovery proves nothing was written.
        checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
        throw error
      })
      admission = await admit()
    }
    if (unsteerable) {
      return null
    }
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
