import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { pendingStructuredAgentSessionPrompt } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { automationRunApprovalCallerKey } from '../../../shared/orchestration/approvals/worker-approval-payload'
import {
  answerChatApproval,
  type ChatApprovalHost
} from '../../runtime/orchestration/workers/approvals/chat-worker-approval-prompt'
import { workerApprovalOption } from '../../runtime/orchestration/workers/approvals/worker-approval'
import { describeAutomationPrompt } from './automation-run-owner-notice'

export const UNATTENDED_AUTOMATION_DENY_FEEDBACK =
  'This is an unattended automation run and nobody is present to approve permission requests. Do not retry or wait for approval. Continue without it and say in your final answer what you could not do. The owner can allow it by giving this automation Full access.'

export type UnattendedRunPromptHost = Partial<ChatApprovalHost> & {
  currentWork(sessionId: string): Promise<{
    actionablePrompts?(): readonly AgentJournalRenderItem[]
    scope?: Parameters<typeof pendingStructuredAgentSessionPrompt>[0]
  } | null>
}

export type UnattendedBlockedPromptKind = 'question' | 'plan' | 'permission'

export type UnattendedBlockedPrompt = {
  prompt: AgentJournalRenderItem
  kind: UnattendedBlockedPromptKind
  what?: string
}

export type SettleUnattendedRunPromptsResult = {
  blocked: UnattendedBlockedPrompt | null
}

function blockedPrompt(
  prompt: AgentJournalRenderItem,
  kind: UnattendedBlockedPromptKind
): UnattendedBlockedPrompt {
  const what = describeAutomationPrompt(prompt)?.what
  return { prompt, kind, ...(what ? { what } : {}) }
}

function fullChatApprovalHost(host: UnattendedRunPromptHost): ChatApprovalHost | undefined {
  return host.approvalPrompt && host.respondToPrompt && host.deps?.store
    ? {
        approvalPrompt: host.approvalPrompt.bind(host),
        respondToPrompt: host.respondToPrompt.bind(host),
        deps: host.deps
      }
    : undefined
}

/** Auto-refuses tool permission prompts in an unattended chat automation run's own turn; returns
 *  the first prompt Orca cannot refuse (question, plan approval, non-tool subject, ambiguous/missing
 *  refuse option, or a refused write whose prompt stayed pending). */
export async function settleUnattendedRunPrompts(
  host: UnattendedRunPromptHost,
  sessionId: string,
  runId: string,
  turnItemId: string,
  pendingPrompts?: readonly AgentJournalRenderItem[]
): Promise<SettleUnattendedRunPromptsResult> {
  let prompts: readonly AgentJournalRenderItem[]
  if (pendingPrompts !== undefined) {
    prompts = pendingPrompts
  } else {
    const work = await host.currentWork(sessionId)
    if (!work) {
      return { blocked: null }
    }
    const isPendingInRunTurn = pendingStructuredAgentSessionPrompt(work.scope)
    prompts = (work.actionablePrompts?.() ?? []).filter(
      (item) =>
        item.turnScope?.kind === 'turn' &&
        item.turnScope.turnItemId === turnItemId &&
        isPendingInRunTurn(item)
    )
  }
  const callerKey = automationRunApprovalCallerKey(runId)
  const approvalHost = fullChatApprovalHost(host)
  for (const prompt of prompts) {
    const { body } = prompt
    if (body.kind === 'question') {
      return { blocked: blockedPrompt(prompt, 'question') }
    }
    if (body.kind !== 'approval') {
      continue
    }
    if (body.subject?.kind === 'plan') {
      return { blocked: blockedPrompt(prompt, 'plan') }
    }
    if (body.subject || !workerApprovalOption(body.options, 'deny')) {
      return { blocked: blockedPrompt(prompt, 'permission') }
    }
    const answered = await answerChatApproval({
      sessionId,
      approvalId: prompt.itemId,
      callerKey,
      decision: 'deny',
      feedback: UNATTENDED_AUTOMATION_DENY_FEEDBACK,
      prompt: { revision: prompt.revision, body },
      ...(approvalHost ? { host: approvalHost } : {})
    })
    if (!answered.ok && answered.code !== 'approval_not_open') {
      return { blocked: blockedPrompt(prompt, 'permission') }
    }
  }
  return { blocked: null }
}

export function unattendedRunBlockedError(
  agent: string,
  blocked: Pick<UnattendedBlockedPrompt, 'kind' | 'what'>
): string {
  const ask =
    blocked.kind === 'question'
      ? 'a question'
      : blocked.kind === 'plan'
        ? 'to approve a plan'
        : 'for a permission Orca could not refuse'
  const detail = blocked.what ? ` (${blocked.what})` : ''
  return `${agent} asked ${ask}${detail} and nobody was there to answer. Answer it in the chat, or give this automation Full access, then run it again.`
}
