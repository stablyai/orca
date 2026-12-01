import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { routeForOwner } from '@/lib/workspace/ownership/worktree-owner-route'
import { buildWorktreeMetaStateUpdate } from '@/store/slices/worktrees/metadata/worktree-meta-state-update'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { RuntimeWorktreeSetResult } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { MoveToChatRequest } from './move-to-chat-open'

export async function worktreeChatPlacement(
  { bot, worktree }: MoveToChatRequest,
  ...assignment: [] | [string | null]
): Promise<RuntimeWorktreeSetResult> {
  const route = routeForOwner(worktree)
  if (!worktree.identity || !route) {
    throw new Error(
      translate(
        'bots.moveToChat.identityUnavailable',
        'The workspace host identity is unavailable.'
      )
    )
  }
  const target = botTarget(bot)
  const sameRuntime =
    target.kind === 'environment'
      ? route.runtimeEnvironmentId === target.environmentId
      : !route.runtimeEnvironmentId
  if (!sameRuntime && target.kind !== 'local') {
    throw new Error(
      translate(
        'bots.moveToChat.hostUnavailable',
        'This workspace cannot be assigned from the bot host.'
      )
    )
  }
  const result = await callBotRpc<RuntimeWorktreeSetResult>(bot, 'bots.worktreeChat', {
    botId: bot.id,
    worktree: `identity:${worktree.identity.key}`,
    ...(!sameRuntime ? { worktreeEnvironmentId: route.runtimeEnvironmentId } : {}),
    ...(assignment.length ? { chatId: assignment[0] } : {})
  })
  if (assignment.length) {
    useAppStore.setState((state) => {
      const current = selectWorktreesByRepo(state)[worktree.repoId]?.find(
        (row) =>
          getWorktreeHostIdentity(row) === getWorktreeHostIdentity(worktree) &&
          row.identity?.key === worktree.identity?.key
      )
      return current
        ? buildWorktreeMetaStateUpdate(state, {
            worktreeId: current.id,
            executionHostId: current.hostId,
            updates: { botChat: result.worktree.botChat }
          })
        : state
    })
  }
  return result
}
