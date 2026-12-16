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
  const completedGroups = new Set<string>()
  let pendingGroup: BotGroup | undefined
  let uncertainGroup = false
  const total = plan.bots.length + plan.groups.length

  async function checkTeam(projectId: string): Promise<void> {
    const { bots } = await callBotRpc<{ bots: Bot[] }>(host, 'bots.list')
    const team = new Set(bots.filter((bot) => bot.projectId === projectId).map((bot) => bot.id))
    for (const id of newIds.values()) {
      if (!team.has(id)) {
        throw new BotFailureError('groupChanged')
      }
    }
  }

  async function createNextGroup(expectedProjectId: string): Promise<void> {
    const mapped = remapTeamGroup(plan.groups[completedGroups.size], newIds)
    if (!mapped) {
      throw new BotFailureError('groupBotGone')
    }
    const { name, botIds, replyMode } = mapped
    // A lost response may follow a successful write. Distinct rooms can share a name and roster.
    if (uncertainGroup) {
      const { groups } = await callBotRpc<{ groups: BotGroup[] }>(host, 'bots.groups.list', {})
      const match = groups.find(
        (group) =>
          !completedGroups.has(group.id) &&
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
        botIds,
        expectedProjectId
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
    completedGroups.add(pendingGroup.id)
    pendingGroup = undefined
    uncertainGroup = false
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
    const report = (): void => {
      const completed = newIds.size + completedGroups.size
      if (completed < total) {
        onProgress(completed, total)
      }
    }
    report()
    try {
      if (newIds.size && newIds.size < plan.bots.length) {
        await checkTeam(target.id)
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
      if (completedGroups.size < plan.groups.length) {
        await checkTeam(target.id)
      }
      while (completedGroups.size < plan.groups.length) {
        await createNextGroup(target.id)
        report()
      }
    } finally {
      await Promise.allSettled([refreshBotHost(host.hostId), refreshBotHostGroups(host.hostId)])
    }
    await checkTeam(target.id)
    onProgress(total, total)
  }
}
