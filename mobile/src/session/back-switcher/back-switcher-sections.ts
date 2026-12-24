import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { BotRowStatus } from '../../../../src/shared/bots/bot-row-status'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { BotHomePlace } from '../../bots/use-open-bot-home'
import { agentStatusGroup } from '../../agents/agent-list-rows'
import { agentDotState } from '../../worktree/agent-lineage/agent-row-display'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

export const BACK_SWITCHER_MAX_THREADS = 15

export type BackSwitcherStatusTone = 'needs-you' | 'working' | 'idle' | 'paused'

export type BackSwitcherBotItem = {
  id: string
  kind: 'bot'
  bot: PhoneBot
  place: BotHomePlace
  avatar: MobileBotAvatarSource
  title: string
  subtitle: string | null
  statusTone: BackSwitcherStatusTone
  needsYouCount: number
  isCurrent: boolean
}

export type BackSwitcherThreadItem = {
  id: string
  kind: 'thread'
  hostId: string
  worktreeId: string
  executionHost?: ExecutionHostId
  paneKey: string | null
  title: string
  subtitle: string | null
  statusTone: Exclude<BackSwitcherStatusTone, 'paused'>
  needsYouCount: number
  isCurrent: boolean
}

export type BackSwitcherItem = BackSwitcherBotItem | BackSwitcherThreadItem

export type BackSwitcherSection = {
  id: 'bots' | 'threads'
  title: string
  items: readonly BackSwitcherItem[]
}

export type BackSwitcherBotSource = {
  bot: PhoneBot
  place: BotHomePlace
  hostLabel?: string
  status?: BotRowStatus | null
  needsYouCount?: number
}

export type BuildBackSwitcherSectionsArgs = {
  hostId: string | undefined
  bots: readonly BackSwitcherBotSource[]
  worktrees: readonly Worktree[]
  currentWorktreeId: string | undefined
  currentExecutionHost: ExecutionHostId | undefined
  now: number
  labels?: {
    botsSection?: string
    threadsSection?: string
    needsYou?: string
    working?: string
    paused?: string
  }
}

function statusRank(tone: BackSwitcherStatusTone): number {
  switch (tone) {
    case 'needs-you':
      return 0
    case 'working':
      return 1
    case 'idle':
      return 2
    case 'paused':
      return 3
  }
}

function botTone(
  bot: PhoneBot,
  status: BotRowStatus | null | undefined,
  needsYouCount: number
): BackSwitcherStatusTone {
  if (bot.paused) {
    return 'paused'
  }
  if (needsYouCount > 0 || status === 'permission') {
    return 'needs-you'
  }
  if (status === 'working') {
    return 'working'
  }
  return 'idle'
}

function knownTime(at: number | null | undefined): number {
  return at !== undefined && at !== null && at > 0 ? at : 0
}

export function buildBackSwitcherSections(
  args: BuildBackSwitcherSectionsArgs
): BackSwitcherSection[] {
  const {
    hostId,
    bots,
    worktrees,
    currentWorktreeId,
    currentExecutionHost,
    now,
    labels = {}
  } = args
  const currentExec = currentExecutionHost ?? LOCAL_EXECUTION_HOST_ID
  const needsYouLabel = labels.needsYou ?? 'Needs you'
  const workingLabel = labels.working ?? 'Working'
  const pausedLabel = labels.paused ?? 'Paused'

  const botHomeKeys = new Set<string>()
  const botItems: { item: BackSwitcherBotItem; order: number; activityAt: number }[] = []

  const worktreeActivityByKey = new Map<string, number>()
  for (const wt of worktrees) {
    const wtExec = wt.hostId ?? LOCAL_EXECUTION_HOST_ID
    const ts = Math.max(knownTime(wt.lastActivityAt), knownTime(wt.lastOutputAt))
    worktreeActivityByKey.set(`${wtExec}\n${wt.worktreeId}`, ts)
  }

  for (let i = 0; i < bots.length; i += 1) {
    const source = bots[i]!
    const { bot, place, hostLabel, status, needsYouCount = 0 } = source
    const homeWorktreeId = botHomeWorktreeId(bot)
    const onCurrentPairedHost = hostId !== undefined && place.pairedHostId === hostId
    if (onCurrentPairedHost) {
      botHomeKeys.add(`${place.executionHost}\n${homeWorktreeId}`)
    }
    const tone = botTone(bot, status, needsYouCount)
    const statusWord =
      tone === 'paused'
        ? pausedLabel
        : tone === 'needs-you'
          ? needsYouLabel
          : tone === 'working'
            ? workingLabel
            : null
    const subtitleParts = [statusWord, hostLabel ?? null].filter(Boolean)
    const isCurrent =
      onCurrentPairedHost &&
      currentWorktreeId !== undefined &&
      homeWorktreeId === currentWorktreeId &&
      place.executionHost === currentExec
    botItems.push({
      item: {
        id: `bot:${place.pairedHostId}:${place.executionHost}:${bot.id}`,
        kind: 'bot',
        bot,
        place,
        avatar: mobileBotAvatarSource(bot),
        title: bot.name,
        subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : null,
        statusTone: tone,
        needsYouCount,
        isCurrent
      },
      order: i,
      activityAt:
        (onCurrentPairedHost
          ? worktreeActivityByKey.get(`${place.executionHost}\n${homeWorktreeId}`)
          : undefined) ?? knownTime(bot.updatedAt)
    })
  }

  botItems.sort((a, b) => {
    const rankDiff = statusRank(a.item.statusTone) - statusRank(b.item.statusTone)
    if (rankDiff !== 0) {
      return rankDiff
    }
    if (a.activityAt !== b.activityAt) {
      return b.activityAt - a.activityAt
    }
    return a.order - b.order
  })

  const threadCandidates: {
    item: BackSwitcherThreadItem
    activityAt: number
    hasAgents: boolean
  }[] = []

  if (hostId !== undefined) {
    for (const wt of worktrees) {
      if (wt.isArchived) {
        continue
      }
      const wtExec = wt.hostId ?? LOCAL_EXECUTION_HOST_ID
      if (botHomeKeys.has(`${wtExec}\n${wt.worktreeId}`)) {
        continue
      }
      let needsYouCount = 0
      let workingCount = 0
      let bestNeedsYouPaneKey: string | null = null
      let bestNeedsYouStartedAt = -1
      let bestWorkingPaneKey: string | null = null
      let bestWorkingStartedAt = -1
      const agents = wt.agents ?? []
      for (const agent of agents) {
        const state = agentDotState(agent, now)
        const group = agentStatusGroup(state)
        if (group === 'needs-you') {
          needsYouCount += 1
          if (agent.stateStartedAt > bestNeedsYouStartedAt) {
            bestNeedsYouStartedAt = agent.stateStartedAt
            bestNeedsYouPaneKey = agent.paneKey ?? null
          }
        } else if (group === 'working') {
          workingCount += 1
          if (agent.stateStartedAt > bestWorkingStartedAt) {
            bestWorkingStartedAt = agent.stateStartedAt
            bestWorkingPaneKey = agent.paneKey ?? null
          }
        }
      }
      const bestPaneKey = needsYouCount > 0 ? bestNeedsYouPaneKey : bestWorkingPaneKey
      const tone: BackSwitcherThreadItem['statusTone'] =
        needsYouCount > 0 ? 'needs-you' : workingCount > 0 ? 'working' : 'idle'
      const isCurrent =
        currentWorktreeId !== undefined &&
        wt.worktreeId === currentWorktreeId &&
        wtExec === currentExec
      const title = wt.displayName || wt.repo || wt.branch || wt.worktreeId
      const statusWord =
        tone === 'needs-you' ? needsYouLabel : tone === 'working' ? workingLabel : null
      const placeName =
        wt.repo && wt.repo !== title ? wt.repo : wt.branch && wt.branch !== title ? wt.branch : null
      const subtitleParts = [statusWord, placeName].filter(Boolean)
      const activityAt = Math.max(knownTime(wt.lastActivityAt), knownTime(wt.lastOutputAt))
      threadCandidates.push({
        item: {
          id: `thread:${hostId}:${wtExec}:${wt.worktreeId}`,
          kind: 'thread',
          hostId,
          worktreeId: wt.worktreeId,
          ...(wtExec !== LOCAL_EXECUTION_HOST_ID ? { executionHost: wtExec } : {}),
          paneKey: bestPaneKey,
          title,
          subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : null,
          statusTone: tone,
          needsYouCount,
          isCurrent
        },
        activityAt,
        hasAgents: agents.length > 0 || wt.liveTerminalCount > 0
      })
    }
  }

  threadCandidates.sort((a, b) => {
    const rankDiff = statusRank(a.item.statusTone) - statusRank(b.item.statusTone)
    if (rankDiff !== 0) {
      return rankDiff
    }
    if (a.item.isCurrent !== b.item.isCurrent) {
      return a.item.isCurrent ? -1 : 1
    }
    if (a.hasAgents !== b.hasAgents) {
      return a.hasAgents ? -1 : 1
    }
    return b.activityAt - a.activityAt
  })

  const sections: BackSwitcherSection[] = []
  if (botItems.length > 0) {
    sections.push({
      id: 'bots',
      title: labels.botsSection ?? 'Bots',
      items: botItems.map((entry) => entry.item)
    })
  }
  const shownThreads = threadCandidates
    .slice(0, BACK_SWITCHER_MAX_THREADS)
    .map((entry) => entry.item)
  if (shownThreads.length > 0) {
    sections.push({
      id: 'threads',
      title: labels.threadsSection ?? 'Active threads',
      items: shownThreads
    })
  }
  return sections
}
