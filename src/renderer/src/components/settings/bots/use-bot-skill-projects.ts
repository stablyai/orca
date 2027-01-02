import { useEffect, useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { callBotRpc, type BotOnHost, type BotRef } from '@/lib/bot-hosts'
import { useSharedBotProjects } from '@/components/bots/settings-view/use-shared-bot-projects'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { catalogOwnsHost } from '@/store/project-groups/project-group-owner-routing'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Bot } from '#shared/bot-types'
import type { Repo } from '#shared/repository/repo-types'
import type { BotOwnSkillsView, BotSkillProjectView } from '#shared/bots/skills/bot-skill-projects'

/** What the Skills page draws of a project. */
export type BotSkillRepo = Pick<Repo, 'id' | 'displayName' | 'connectionId' | 'executionHostId'> & {
  /** Absent for a teammate: their host keeps its folders to itself. */
  path?: string
}

/** The projects the bot's host lists, the only ones it can resolve: its own, and those it reaches over SSH. */
export function useBotHostRepos(bot: Bot): readonly BotSkillRepo[] {
  const { hostId } = bot
  const repos = useUserManagedRepos()
  const own = useMemo(
    () => repos.filter((repo) => catalogOwnsHost(hostId, getRepoExecutionHostId(repo))),
    [repos, hostId]
  )
  return useSharedBotProjects(bot)?.repos ?? own
}

/** The projects' skills as the bot's host reads them: its projects are that host's. */
function scanBotSkillProjects(
  bot: BotOnHost,
  repoIds: readonly string[]
): Promise<BotSkillProjectView[]> {
  return callBotRpc(bot, 'bots.skillProjects.scan', {
    repoIds
  }).then((answer) => answer.projects)
}

/** How often the host came back: reads follow that, and going away keeps what they last found. */
function useHostComebacks(hostId: BotOnHost['hostId']): number {
  const offline = useBotHostOffline(hostId)
  const [seen, setSeen] = useState({ offline, comebacks: 0 })
  if (seen.offline !== offline) {
    setSeen({ offline, comebacks: seen.comebacks + (offline ? 0 : 1) })
  }
  return seen.comebacks
}

/** The projects' skills, read again whenever the list changes; null until the first read lands. */
export function useBotSkillProjects(
  bot: BotOnHost,
  repoIds: readonly string[],
  enabled = true
): Map<string, BotSkillProjectView> | null {
  const [views, setViews] = useState<Map<string, BotSkillProjectView> | null>(null)
  const key = repoIds.join('\n')
  const { hostId } = bot
  const comebacks = useHostComebacks(hostId)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let current = true
    const ids = key ? key.split('\n') : []
    void scanBotSkillProjects({ hostId }, ids)
      .then((projects) => {
        if (current) {
          setViews(new Map(projects.map((project) => [project.repoId, project])))
        }
      })
      .catch(() => {
        if (current) {
          setViews(new Map())
        }
      })
    return () => {
      current = false
    }
  }, [key, enabled, hostId, comebacks])
  return views
}

/** The bot's own skills as its host reads them, read again when its agent changes; undefined until
 *  the read lands, null from a host too old to send them. */
export function useBotOwnSkills(
  bot: BotRef & { agent: string }
): BotOwnSkillsView | null | undefined {
  const [own, setOwn] = useState<BotOwnSkillsView | null | undefined>(undefined)
  const { hostId, id, agent } = bot
  const comebacks = useHostComebacks(hostId)
  useEffect(() => {
    let current = true
    setOwn(undefined)
    void callBotRpc({ hostId }, 'bots.skillProjects.scan', {
      repoIds: [],
      botId: id
    })
      .then((answer) => answer.own ?? null)
      .catch(() => null)
      .then((read) => {
        if (current) {
          setOwn(read)
        }
      })
    return () => {
      current = false
    }
  }, [hostId, id, agent, comebacks])
  return own
}

/** What a bot loads skills from, as a names line lists it: its own skills, when it has any, then its projects. */
export function botSkillSourceNames(
  own: BotOwnSkillsView | null | undefined,
  projectNames: readonly string[]
): string[] {
  const hasOwn = own ? own.skills.length + own.agentOnly.length > 0 : false
  return [
    ...(hasOwn ? [translate('settings.bots.skills.ownShort', 'Own skills')] : []),
    ...projectNames
  ]
}
