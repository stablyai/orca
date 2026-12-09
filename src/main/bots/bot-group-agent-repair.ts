import type { BotGroup, BotGroupMember } from '../../shared/bots/bot-group'
import { closeSessions, runRetirementAwareGroupOperation } from './bot-group-retiring'
import { requireStructuredHost } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import { retireMembers, startMembers } from './bot-group-membership'
import { botRemovalInProgress, undoBotRemoval } from './bot-group-removal'

/** Called with the group queue held, including before admitting a new post. */
export async function repairBotGroupMembers(
  groups: BotGroupRuntime,
  groupId: string
): Promise<BotGroup> {
  let previous = groups.store.get(groupId)
  const bots = groups.runtime.bots.list()
  let rolledBack = false
  const restore = (members: BotGroupMember[]) =>
    members.map((member) => {
      if (member.retirementRemoval && botRemovalInProgress(groups, member.botId)) {
        throw new Error('Bot deletion is in progress')
      }
      if (!member.retirementRemoval || !bots.some((bot) => bot.id === member.botId)) {
        return member
      }
      rolledBack = true
      return undoBotRemoval(member)
    })
  previous = {
    ...previous,
    members: restore(previous.members),
    ...(previous.threads && {
      threads: previous.threads.map((thread) => ({
        ...thread,
        members: restore(thread.members)
      }))
    })
  }
  if (rolledBack) {
    groups.store.put(previous)
    groups.changed(groupId)
  }
  const host = await requireStructuredHost(groups.runtime)
  const fresh: BotGroupMember[] = []
  let changed = false
  const repair = async (members: BotGroupMember[]): Promise<BotGroupMember[]> => {
    const result: BotGroupMember[] = []
    for (const member of members) {
      if (member.retirementRemoval) {
        if (groups.runtime.bots.list().some((bot) => bot.id === member.botId)) {
          throw new Error('Bot deletion has not completed')
        }
        changed = true
        continue
      }
      const bot = bots.find((entry) => entry.id === member.botId)
      const record = host.deps.store.getConversation(member.sessionId)
      if (!bot || !record) {
        throw new Error('Cannot verify the bot group member session')
      }
      if (record.provider === bot.agent && !member.retiring) {
        changed ||= member.agent !== bot.agent
        result.push({ ...member, agent: bot.agent })
        continue
      }
      const [replacement] = await startMembers(groups, [bot])
      fresh.push(replacement)
      result.push({
        ...replacement,
        automationSessionIds: [...(member.automationSessionIds ?? []), member.sessionId]
      })
      changed = true
    }
    return result
  }
  try {
    const members = await repair(previous.members)
    const threads: NonNullable<BotGroup['threads']> | undefined = previous.threads ? [] : undefined
    for (const thread of previous.threads ?? []) {
      threads!.push({ ...thread, members: await repair(thread.members) })
    }
    if (!changed) {
      return previous
    }
    const verify = () => {
      for (const member of [
        ...previous.members,
        ...(previous.threads ?? []).flatMap((thread) => thread.members)
      ]) {
        if (
          member.retirementRemoval &&
          groups.runtime.bots.list().some((bot) => bot.id === member.botId)
        ) {
          throw new Error('Bot deletion has not completed')
        }
      }
      for (const member of [...members, ...(threads ?? []).flatMap((thread) => thread.members)]) {
        const bot = groups.runtime.bots.list().find((entry) => entry.id === member.botId)
        if (!bot || member.agent !== bot.agent) {
          throw new Error('Bot agent changed during group repair')
        }
      }
    }
    const repaired = await retireMembers(
      groups,
      { ...previous, members, ...(threads && { threads }) },
      verify
    )
    return groups.named(repaired)
  } catch (error) {
    const current = groups.store.get(groupId)
    const retained = new Set(
      [current.members, ...(current.threads ?? []).map((thread) => thread.members)]
        .flat()
        .map((member) => member.sessionId)
    )
    await closeSessions(
      groups,
      fresh.filter((member) => !retained.has(member.sessionId))
    )
    throw error
  }
}

export async function repairBotGroups(groups: BotGroupRuntime, botId?: string): Promise<void> {
  const targets = groups.store
    .list()
    .filter((group) => !botId || group.members.some((member) => member.botId === botId))
  const results = await Promise.allSettled(
    targets.map((group) =>
      runRetirementAwareGroupOperation(groups, group.id, () =>
        repairBotGroupMembers(groups, group.id)
      )
    )
  )
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Could not repair every bot group')
  }
}
