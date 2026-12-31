import { useEffect, useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { callBotRpc, type BotOnHost, type BotRef } from '@/lib/bot-hosts'
import { catalogOwnsHost } from '@/store/project-groups/project-group-owner-routing'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { BotOwnSkillsView, BotSkillProjectView } from '#shared/bots/skills/bot-skill-projects'

type SharedHostChoices = RpcResultByMethod['bots.hostChoices']

/** What the settings of a shared bot choose from on its owner's computer: this window lists only the
 *  bot's own workspaces there. Null for this person's own bot, and until it is read. */
export function useSharedBotHostChoices({ hostId, id }: BotRef): SharedHostChoices | null {
  const shared = useSharedBotHostOf(hostId) !== null
  const [read, setRead] = useState<SharedHostChoices | null>(null)
  useEffect(() => {
    let current = true
    setRead(null)
    if (shared) {
      void callBotRpc({ hostId }, 'bots.hostChoices', { botId: id })
        .then((answer) => current && setRead(answer))
        .catch(() => {})
    }
    return () => {
      current = false
    }
  }, [shared, hostId, id])
  return read
}

/** The projects the bot's host lists, the only ones it can resolve: its own, and those it reaches over SSH. */
export function useBotHostRepos(bot: BotRef): readonly Repo[] {
  const { hostId } = bot
  const shared = useSharedBotHostChoices(bot)
  const repos = useUserManagedRepos()
  return useMemo(
    () =>
      shared?.repos ??
      repos.filter((repo) => catalogOwnsHost(hostId, getRepoExecutionHostId(repo))),
    [shared, repos, hostId]
  )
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

/** The projects' skills, read again whenever the list changes; null until the first read lands. */
export function useBotSkillProjects(
  bot: BotOnHost,
  repoIds: readonly string[],
  enabled = true
): Map<string, BotSkillProjectView> | null {
  const [views, setViews] = useState<Map<string, BotSkillProjectView> | null>(null)
  const key = repoIds.join('\n')
  const { hostId } = bot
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
  }, [key, enabled, hostId])
  return views
}

/** The bot's own skills as its host reads them, read again when its agent changes; undefined until
 *  the read lands, null from a host too old to send them. */
export function useBotOwnSkills(
  bot: BotRef & { agent: string }
): BotOwnSkillsView | null | undefined {
  const [own, setOwn] = useState<BotOwnSkillsView | null | undefined>(undefined)
  const { hostId, id, agent } = bot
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
  }, [hostId, id, agent])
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
