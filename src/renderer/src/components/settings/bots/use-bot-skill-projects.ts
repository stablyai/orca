import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { callBotRpc, type BotOnHost, type BotRef } from '@/lib/bot-hosts'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  indexOfRepoSearchText,
  searchRepos,
  toRepoSearchQuery
} from '@/lib/workspace/catalog/repo-search'
import { skillCount } from './BotSkillRowParts'
import {
  chunkBotSkillProjectIds,
  type BotOwnSkillsView,
  type BotSkillProjectView
} from '../../../../../shared/bots/bot-skill-projects'
import type { Repo } from '../../../../../shared/repository/repo-types'

/** Projects in the desktop catalog that belong to the bot's own host. A local bot sees this
 *  computer's repos and its SSH targets (which scan marks `remote`); a paired runtime bot sees
 *  only repos owned by that runtime host. */
export function reposOnBotHost(repos: readonly Repo[], botHostId: ExecutionHostId): Repo[] {
  const canonicalBotHost = canonicalExecutionHostId(botHostId) ?? botHostId
  if (canonicalBotHost === LOCAL_EXECUTION_HOST_ID) {
    return repos.filter(
      (repo) => parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime'
    )
  }
  return repos.filter(
    (repo) => canonicalExecutionHostId(getRepoExecutionHostId(repo)) === canonicalBotHost
  )
}

export type BotSkillPickerItem = {
  id: string
  displayName: string
}

/** Linked project IDs not present in the bot's host catalog stay selectable so wrong links can be unlinked. */
export function unlistedLinkedSkillProjectIds(
  repos: readonly Repo[],
  linked: readonly string[]
): string[] {
  const listed = new Set(repos.map((repo) => repo.id))
  return [...new Set(linked.filter((id) => !listed.has(id)))]
}

/** Picker rows for Link a project: matching repos on the bot's host plus any unlisted already-linked IDs. */
export function filterBotSkillPickerItems(
  repos: readonly Repo[],
  unlisted: readonly string[],
  query: string,
  views: ReadonlyMap<string, BotSkillProjectView> | null,
  linkedViews?: ReadonlyMap<string, BotSkillProjectView> | null
): BotSkillPickerItem[] {
  const hostItems = searchRepos(repos, query).map((repo) => ({
    id: repo.id,
    displayName: repo.displayName
  }))
  const needle = toRepoSearchQuery(query)
  const unlistedItems = unlisted.flatMap((id) => {
    const displayName = views?.get(id)?.name ?? linkedViews?.get(id)?.name ?? id
    if (
      needle.lower &&
      indexOfRepoSearchText(displayName, needle) === -1 &&
      indexOfRepoSearchText(id, needle) === -1
    ) {
      return []
    }
    return [{ id, displayName }]
  })
  return [...hostItems, ...unlistedItems]
}

export function botSkillPickerDetail(view: BotSkillProjectView | undefined): string {
  if (!view) {
    return ''
  }
  if (view.status === 'remote') {
    return translate('settings.bots.skills.notYet', 'Not available yet')
  }
  if (view.status === 'missing') {
    return translate('settings.bots.skills.missing', 'This project is no longer in Orca.')
  }
  return view.skills.length > 0
    ? skillCount(view.skills.length)
    : translate('settings.bots.skills.noneShort', 'No skills')
}

/** The projects' skills as the bot's host reads them: its projects are that host's. */
export async function scanBotSkillProjects(
  bot: BotOnHost,
  repoIds: readonly string[]
): Promise<BotSkillProjectView[]> {
  const batches = chunkBotSkillProjectIds(repoIds)
  const answers = await Promise.all(
    batches.map((batch) =>
      callBotRpc<{ projects: BotSkillProjectView[] }>(bot, 'bots.skillProjects.scan', {
        repoIds: batch
      })
    )
  )
  return answers.flatMap((answer) => answer.projects)
}

/** The projects' skills, read again whenever the list changes; null until the first read lands. */
export function useBotSkillProjects(
  bot: BotOnHost,
  repoIds: readonly string[],
  enabled = true
): Map<string, BotSkillProjectView> | null {
  const [state, setState] = useState<{
    hostId: ExecutionHostId
    views: Map<string, BotSkillProjectView>
  } | null>(null)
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
          setState({ hostId, views: new Map(projects.map((project) => [project.repoId, project])) })
        }
      })
      .catch(() => {
        if (current) {
          setState({ hostId, views: new Map() })
        }
      })
    return () => {
      current = false
    }
  }, [key, enabled, hostId])
  return state?.hostId === hostId ? state.views : null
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
    void callBotRpc<{ own?: BotOwnSkillsView }>({ hostId }, 'bots.skillProjects.scan', {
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
