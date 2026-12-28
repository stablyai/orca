import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import {
  programStatusAttentionLabel,
  resolveProgramStatusPresentation
} from '#shared/program-status/presentation'
import { userAttentionLine } from '#shared/program-status/user-attention'

/** A block or an ask for the person takes precedence over progress. */
export function formatWorktreePsProgramStatus(agents: readonly RuntimeWorktreeAgentRow[]): string {
  let progress: number | undefined
  for (const agent of agents) {
    const presentation = resolveProgramStatusPresentation({
      state: agent.state,
      programStatus: agent.programStatus,
      userAttention: agent.userAttention,
      toolName: agent.toolName ?? undefined
    })
    if (presentation.attention) {
      return `  (${programStatusAttentionLabel(presentation.attention)})`
    }
    if (presentation.userAttention) {
      return `  (${userAttentionLine(presentation.userAttention)})`
    }
    progress ??= presentation.progress
  }
  return progress === undefined ? '' : `  ${progress}%`
}
