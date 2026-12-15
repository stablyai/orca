import { refreshBotHost } from '@/lib/bot-host-refresh'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { callBotRpc, ownBotHost } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupReplyMode } from '../../../../shared/bots/bot-group'
import { BotFailureError } from '../../../../shared/bots/bot-failure-copy'
import { remapTeamGroup, type BotTeamReusePlan } from '../../../../shared/bots/bot-team-reuse'
import { getProjectHostIds } from '../../../../shared/project/catalog/project-compatibility-host-merge'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'

function sameResponder(current: BotGroupReplyMode, desired: BotGroupReplyMode): boolean {
  return current.kind === 'bot'
    ? desired.kind === 'bot' && current.botId === desired.botId
    : current.kind === desired.kind
}

export function createBotTeamReuseRun(
  plan: BotTeamReusePlan,
  purposes: ReadonlyMap<string, string>
) {
  const host = ownBotHost()
  const newIds = new Map<string, string>()
  let completedGroups = 0
  let pendingGroup: BotGroup | undefined
  let uncertainGroup = false
  const total = plan.bots.length + plan.groups.length

  async function createNextGroup(): Promise<void> {
    const mapped = remapTeamGroup(plan.groups[completedGroups], newIds)
    if (!mapped) {
      throw new BotFailureError('groupBotGone')
    }
    const { name, botIds, replyMode } = mapped
    // A lost response may follow a successful write. Only our new IDs can identify this room.
    if (uncertainGroup) {
      const { groups } = await callBotRpc<{ groups: BotGroup[] }>(host, 'bots.groups.list', {})
      const match = groups.find(
        (group) =>
          (!pendingGroup || group.id === pendingGroup.id) &&
          group.name === name &&
          !group.remoteMembers?.length &&
          group.members.length === botIds.length &&
          group.members.every((member, index) => member.botId === botIds[index])
      )
      // Never replace or overwrite a room the owner has changed between attempts.
      if (pendingGroup && !match) {
        throw new BotFailureError('groupChanged')
      }
      if (
        match &&
        match.revision !== (pendingGroup?.revision ?? 1) &&
        !sameResponder(match.replyMode, replyMode)
      ) {
        throw new BotFailureError('groupChanged')
      }
      pendingGroup = match
    }
    if (!pendingGroup) {
      uncertainGroup = true
      const { group } = await callBotGroupRpc<{ group: BotGroup }>(host, 'bots.groups.create', {
        name,
        botIds
      })
      pendingGroup = group
    }
    if (!sameResponder(pendingGroup.replyMode, replyMode)) {
      uncertainGroup = true
      await callBotGroupRpc<{ group: BotGroup }>(host, 'bots.groups.update', {
        groupId: pendingGroup.id,
        revision: pendingGroup.revision,
        replyMode
      })
    }
    pendingGroup = undefined
    uncertainGroup = false
    completedGroups++
  }

  // The dialog retains this run across retries. Never use a matching bot name as proof of ownership.
  return async (onProgress: (completed: number, total: number) => void): Promise<void> => {
    const { projects, projectHostSetups, repos } = useAppStore.getState()
    const target = projects.find((project) => project.id === plan.bots[0]?.projectId)
    if (
      plan.problems.length ||
      !target ||
      !getProjectHostIds(target, projectHostSetups, repos).has(host.hostId)
    ) {
      throw new BotFailureError('groupChanged')
    }
    const report = (): void => onProgress(newIds.size + completedGroups, total)
    report()
    try {
      if (newIds.size) {
        // A paused bot can be moved or deleted from another window before a retry.
        const { bots } = await callBotRpc<{ bots: Bot[] }>(host, 'bots.list')
        const team = new Set(bots.filter((bot) => bot.projectId === target.id).map((bot) => bot.id))
        for (const id of newIds.values()) {
          if (!team.has(id)) {
            throw new BotFailureError('groupChanged')
          }
        }
      }
      for (const { sourceId, name, agent, launch, projectId } of plan.bots) {
        if (newIds.has(sourceId)) {
          continue
        }
        const purpose = purposes.get(sourceId)?.trim()
        const { bot } = await callBotRpc<{ bot: Bot }>(host, 'bots.create', {
          name,
          agent,
          launch,
          projectId,
          permissionMode: 'ask',
          startPaused: true,
          ...(purpose && { seed: { purpose } })
        } satisfies BotCreateParams)
        newIds.set(sourceId, bot.id)
        report()
      }
      while (completedGroups < plan.groups.length) {
        await createNextGroup()
        report()
      }
    } finally {
      await Promise.allSettled([refreshBotHost(host.hostId), refreshBotHostGroups(host.hostId)])
    }
  }
}
