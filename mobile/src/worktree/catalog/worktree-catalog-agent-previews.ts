import { normalizeAssistantMessagePreview } from '../../../../src/shared/agent-status/contracts/agent-status-field-normalization'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { Worktree } from '../workspace-list/workspace-list-types'

/** Backfills precomputed plain-text agent previews once on catalog admission for older hosts that omit them. */
export function populateMissingWorktreeAgentPreviews(
  worktrees: Worktree[],
  previous?: readonly Worktree[] | null
): Worktree[] {
  const needsFill = worktrees.some((worktree) =>
    worktree.agents?.some(
      (agent) =>
        agent.lastAssistantMessagePreview === undefined && Boolean(agent.lastAssistantMessage)
    )
  )
  if (!needsFill) {
    return worktrees
  }
  const previousByPaneKey = new Map<string, RuntimeWorktreeAgentRow>()
  if (previous) {
    for (const worktree of previous) {
      if (!worktree.agents) {
        continue
      }
      for (const agent of worktree.agents) {
        previousByPaneKey.set(agent.paneKey, agent)
      }
    }
  }
  return worktrees.map((worktree) => {
    if (
      !worktree.agents?.some(
        (agent) =>
          agent.lastAssistantMessagePreview === undefined && Boolean(agent.lastAssistantMessage)
      )
    ) {
      return worktree
    }
    return {
      ...worktree,
      agents: worktree.agents.map((agent) => {
        if (agent.lastAssistantMessagePreview !== undefined || !agent.lastAssistantMessage) {
          return agent
        }
        const prior = previousByPaneKey.get(agent.paneKey)
        const preview =
          prior &&
          prior.lastAssistantMessage === agent.lastAssistantMessage &&
          prior.lastAssistantMessagePreview !== undefined
            ? prior.lastAssistantMessagePreview
            : (normalizeAssistantMessagePreview(agent.lastAssistantMessage) ?? '')
        return { ...agent, lastAssistantMessagePreview: preview }
      })
    }
  })
}
