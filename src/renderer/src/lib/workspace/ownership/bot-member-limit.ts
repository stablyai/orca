// What a team Member may do with a bot shared with them, decided here for every screen: they use the
// bot; only its Admins change it, or open anything else on its computer. Everyone else has no limit.
import { readBots, readHostBots } from '@/lib/bot-catalog-snapshot'
import { botMemberSentence } from '@/runtime/rpc/calls/bot-member-refusal'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Bot } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import { teammateViewKeyOf } from '#shared/workspace/identity/teammate-view-owner-name'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

type ViewedBot = Pick<Bot, 'shareViewer'>

/** Why this person can't change the bot, with whom to ask; null when they can. */
export function botMemberReason(bot: ViewedBot | null | undefined): string | null {
  return bot?.shareViewer?.role === 'member'
    ? botMemberSentence(bot.shareViewer.admins ?? [])
    : null
}

/** The same for everything on `hostId`: a shared bot's host lists that bot alone. */
export function hostMemberReason(hostId: ExecutionHostId): string | null {
  return botMemberReason(sharedBotOnHost(hostId))
}

/** The shared bot whose computer `hostId` is, also through somebody's view of it; null elsewhere. */
export function sharedBotOnHost(hostId: ExecutionHostId): Bot | null {
  const host = parseExecutionHostId(hostId)
  const viewed = host?.kind === 'runtime' ? teammateViewKeyOf(host.environmentId) : null
  return viewed
    ? (resolveWorkspaceAgent(readBots(), viewed)?.agent ?? null)
    : (readHostBots(hostId).find((bot) => bot.shareViewer) ?? null)
}

/** The same for a workspace: the bot's Home, someone's view of it, or another one on its computer. */
export function workspaceMemberReason(
  state: WorktreeRuntimeOwnerState,
  workspaceId: string | null
): string | null {
  if (!workspaceId) {
    return null
  }
  const bot = resolveWorkspaceAgent(readBots(), workspaceId)?.agent
  if (bot) {
    return botMemberReason(bot)
  }
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, workspaceId)
  return environmentId ? hostMemberReason(toRuntimeExecutionHostId(environmentId)) : null
}

/** The same for writing an open file; one of this computer's own has no limit. */
export function fileMemberReason(
  state: WorktreeRuntimeOwnerState,
  file: Pick<OpenFile, 'worktreeId' | 'runtimeEnvironmentId'>
): string | null {
  return file.runtimeEnvironmentId === null ? null : workspaceMemberReason(state, file.worktreeId)
}
