// Hands a worktree to the bot picked in the composer: the same move-then-tell sequence as
// Hand to bot…, run after the launch starts the agent so the owner does not have to move it afterwards.
import { readBots, takeOverWorkspace } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import {
  botHomeParentFor,
  moveUnderParent,
  placementOf,
  restorePlacement
} from '@/components/bots/hand-to-bot/hand-to-bot-workspace'
import { handOverWorkspace, type HandOverOutcome } from '#shared/bots/work/hand-over-workspace'
import { createdWorktreeTakeOver } from '#shared/bots/work/created-worktree-take-over'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type { Worktree } from '#shared/worktree/types'

/** The bot picked in the Create worktree dialog, addressed by its host too (ids repeat across computers). */
export type HandToBotPick = { botId: string; hostId: ExecutionHostId }

export type CreatedWorktreeHandOver =
  | HandOverOutcome
  | { ok: false; stage: 'bot' | 'home'; error: string }

export async function handOverCreatedWorktree(
  worktree: Worktree,
  pick: HandToBotPick,
  launchAgent?: string | null
): Promise<CreatedWorktreeHandOver> {
  const bot = readBots().find((entry) => entry.id === pick.botId && entry.hostId === pick.hostId)
  if (!bot) {
    return { ok: false, stage: 'bot', error: 'The selected bot is no longer available.' }
  }
  const home = botHomeParentFor(worktree, bot)
  if (!home) {
    return {
      ok: false,
      stage: 'home',
      error: `${bot.name} has no Home where this workspace runs.`
    }
  }
  const before = placementOf(worktree)
  const state = useAppStore.getState()
  const project = state.repos.find((repo) => repo.id === worktree.repoId)?.displayName
  const parsed = parseExecutionHostId(worktree.hostId)
  const environment = parsed?.kind === 'runtime' ? parsed.environmentId : undefined
  const computer = environment
    ? state.runtimeEnvironments.find((entry) => entry.id === environment)?.name
    : undefined
  // The agent the launch actually started (after any pending-chat harness switch); the notice says it keeps running.
  const agent = launchAgent ?? worktree.createdWithAgent
  const agents = agent ? [formatAgentTypeLabel(agent)] : []
  return handOverWorkspace({
    move: () => moveUnderParent(worktree, home),
    notify: () =>
      takeOverWorkspace(bot, {
        chat: 'new',
        takeOver: createdWorktreeTakeOver({
          id: worktree.id,
          name: worktree.displayName,
          project,
          computer,
          environment,
          agents
        })
      }),
    restore: () => restorePlacement(worktree, before, folderWorkspaceKey(bot.folderWorkspaceId))
  })
}

/** Hands over after a launch and reports a failure without failing the created workspace. */
export async function handOverCreatedWorktreeWithToast(
  worktree: Worktree,
  pick: HandToBotPick,
  launchAgent?: string | null
): Promise<void> {
  const handOver = await handOverCreatedWorktree(worktree, pick, launchAgent)
  if (!handOver.ok) {
    toast.error(
      translate(
        'components.newWorkspace.handToBotFailed',
        '{{name}} was created, but handing it to the bot failed. Use Hand to bot from its menu.',
        { name: worktree.displayName }
      )
    )
  }
}
