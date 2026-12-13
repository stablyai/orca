import { useEffect, useState } from 'react'
import { readHostBots } from '@/lib/bot-catalog'
import { readSharedBotHostAccount } from '@/lib/bot-host-orca-account'
import {
  readBotSlack,
  readBotSlackOnDemand,
  readCachedBotSlack,
  slackTeamState,
  type BotSlackView
} from '@/lib/bot-slack-state'
import { botSlackApps, type Bot } from '../../../../../shared/bot-types'
import { otherSlackTeams } from '../../../../../shared/bots/bot-slack-setup-teams'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

/** Prefer the bot's own host. The desktop can supply candidates only for the same account. */
export async function setupTeams(
  bot: Bot,
  named: string | undefined,
  signal?: AbortSignal
): Promise<{ teamIds: string[]; sharedAccountId?: string }> {
  const teamIds = named ? [named] : otherSlackTeams(readHostBots(bot.hostId), bot)
  if (teamIds.length || bot.hostId === LOCAL_EXECUTION_HOST_ID) {
    return { teamIds }
  }
  const target = { slack: bot.slack, slackApps: bot.slackApps }
  const desktopBots = readHostBots(LOCAL_EXECUTION_HOST_ID)
  const desktopTeams = otherSlackTeams(desktopBots, target)
  if (!desktopTeams.length) {
    return { teamIds }
  }
  const sharedAccountId = await readSharedBotHostAccount(bot.hostId, signal)
  const hostTeams = otherSlackTeams(readHostBots(bot.hostId), bot)
  if (hostTeams.length || !sharedAccountId) {
    return { teamIds: hostTeams }
  }
  const latestDesktopBots = readHostBots(LOCAL_EXECUTION_HOST_ID)
  return {
    teamIds:
      latestDesktopBots === desktopBots ? desktopTeams : otherSlackTeams(latestDesktopBots, target),
    sharedAccountId
  }
}

const PICKER_NAME_READ_LIMIT = 8

/** Cached names first. An unopened catalog can cost only a few reads per picker. */
export function useDesktopSlackTeamNames(
  teamIds: readonly string[] | null
): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map())
  useEffect(() => {
    if (!teamIds) {
      return
    }
    const wanted = new Set(teamIds)
    const cached = new Map<string, string>()
    const firstBot = new Map<string, Bot>()
    const add = (into: Map<string, string>, view: BotSlackView): void => {
      if (view.status !== 'ready') {
        return
      }
      for (const team of [view.slack, ...(view.slack.teams ?? [])]) {
        if (
          team.state === 'installed' &&
          team.teamName &&
          wanted.has(team.teamId) &&
          !into.has(team.teamId)
        ) {
          into.set(team.teamId, team.teamName)
        }
      }
    }
    for (const bot of readHostBots(LOCAL_EXECUTION_HOST_ID)) {
      for (const { teamId } of botSlackApps(bot)) {
        if (wanted.has(teamId) && !firstBot.has(teamId)) {
          firstBot.set(teamId, bot)
        }
      }
      add(cached, readCachedBotSlack(bot))
    }
    setNames(cached)
    const missing = new Set<Bot>()
    for (const teamId of teamIds) {
      const bot = firstBot.get(teamId)
      if (bot && !cached.has(teamId)) {
        missing.add(bot)
      }
      if (missing.size === PICKER_NAME_READ_LIMIT) {
        break
      }
    }
    let closed = false
    let known = cached
    void (async () => {
      for (const bot of missing) {
        if (!botSlackApps(bot).some(({ teamId }) => wanted.has(teamId) && !known.has(teamId))) {
          continue
        }
        const current = readCachedBotSlack(bot)
        const view = current.status === 'ready' ? current : await readBotSlackOnDemand(bot)
        if (closed) {
          return
        }
        const updated = new Map(known)
        add(updated, view)
        if (updated.size !== known.size) {
          known = updated
          setNames(updated)
        }
      }
    })()
    return () => {
      closed = true
    }
  }, [teamIds])
  return names
}

/** Whether the bot's own app was made in `teamId`, as its last-read Slack state says. */
export function slackAppMadeIn(bot: Bot, teamId: string): boolean {
  const view = readBotSlack(bot)
  return view.status === 'ready' && slackTeamState(view.slack, teamId).state !== 'not_created'
}
