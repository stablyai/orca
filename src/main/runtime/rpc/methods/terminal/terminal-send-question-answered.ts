import type { z } from 'zod'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { TerminalSend } from '#shared/rpc-contract/terminal/terminal-unary-params'
import {
  statusHarnessOf,
  type AgentStatusHarness
} from '#shared/agent-status/contracts/agent-status-types'
import {
  isAskUserQuestionTool,
  isPotentialQuestionAnsweredSubmitInput,
  isQuestionAnsweredSubmitInput,
  type AgentQuestionAnsweredInferenceRequest
} from '#shared/agent-status/lifecycle/agent-question-answered-intent'

// The Claude wait (by its start) each pane has already sent a key into; only a dialog's first key is a Yes.
const touchedClaudeWaitByPaneKey = new Map<string, number>()
const MAX_TOUCHED_WAITS = 256

function touchClaudeWait(
  paneKey: string,
  row: { agentType?: string; harness?: AgentStatusHarness; state: string; stateStartedAt: number }
): void {
  if (statusHarnessOf(row) !== 'claude' || row.state !== 'waiting') {
    return
  }
  touchedClaudeWaitByPaneKey.delete(paneKey)
  touchedClaudeWaitByPaneKey.set(paneKey, row.stateStartedAt)
  if (touchedClaudeWaitByPaneKey.size > MAX_TOUCHED_WAITS) {
    touchedClaudeWaitByPaneKey.delete(touchedClaudeWaitByPaneKey.keys().next().value!)
  }
}

/** Snapshot before the write so a hook racing the answer wins over inference, as on desktop. */
function captureQuestionAnsweredBaseline(
  input: string,
  getPaneKey: () => string | null
): AgentQuestionAnsweredInferenceRequest | null {
  if (input.length === 0) {
    return null
  }
  const paneKey = getPaneKey()
  if (!paneKey) {
    return null
  }
  const [row] = agentHookServer.getStatusSnapshotForPane(paneKey)
  if (!row) {
    return null
  }
  if (statusHarnessOf(row) === 'claude' && !isAskUserQuestionTool(row.toolName)) {
    const firstKey = touchedClaudeWaitByPaneKey.get(paneKey) !== row.stateStartedAt
    touchClaudeWait(paneKey, row)
    // A remote Enter may follow navigation sent separately, so only an explicit, first `1` is a Yes.
    if (!firstKey || input !== '1') {
      return null
    }
    return { ...baselineOf(paneKey, row), claudePermissionApproval: true }
  }
  // Reject ordinary input before parsing prompt JSON.
  if (
    !isPotentialQuestionAnsweredSubmitInput(input) ||
    !isQuestionAnsweredSubmitInput(input, row.interactivePrompt)
  ) {
    return null
  }
  return baselineOf(paneKey, row)
}

function baselineOf(
  paneKey: string,
  row: ReturnType<typeof agentHookServer.getStatusSnapshotForPane>[number]
): AgentQuestionAnsweredInferenceRequest {
  return {
    paneKey,
    baselineUpdatedAt: row.receivedAt,
    baselineStateStartedAt: row.stateStartedAt,
    baselinePrompt: row.prompt,
    baselineAgentType: row.agentType
  }
}

/** Claude sends no hook once a question is answered or a permission approved, so an accepted send of its submit key clears the wait. */
export function observeQuestionAnswerSend(
  params: z.infer<typeof TerminalSend>,
  runtime: { parts: { records: Pick<TerminalRecordsPart, 'getLiveTerminalPaneKey'> } }
): <T extends { accepted?: boolean }>(result: T) => T {
  // Desktop renderers infer answers from their own input; other writers rely on the host.
  const baseline =
    params.inputKind === 'query-reply' ||
    params.interrupt === true ||
    params.client?.type === 'desktop'
      ? null
      : captureQuestionAnsweredBaseline(
          `${params.text ?? ''}${params.enter === true ? '\r' : ''}`,
          () => runtime.parts.records.getLiveTerminalPaneKey(params.terminal)
        )
  return (result) => {
    if (baseline && result.accepted === true) {
      agentHookServer.inferQuestionAnswered(baseline)
    }
    return result
  }
}
