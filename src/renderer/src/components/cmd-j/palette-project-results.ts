import {
  getRepoExecutionHostIdOrDefault,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import { isCmdJPaletteQueryTooLarge } from './palette-results'
import type { ProjectGroupingSettings } from '../../../../shared/project/grouping/project-grouping-settings'
import {
  cmdJPaletteTokenScore,
  isCmdJPaletteQueryLongEnough,
  isCmdJPaletteQueryOverTokenLimit,
  isCmdJPaletteSingleCharacterQuery,
  keepCmdJPaletteTitleStartCandidates,
  uniqueCmdJPaletteQueryTokens,
  normalizeCmdJPaletteQuery,
  uniqueNormalizedCmdJPaletteKeywords
} from './palette-query-tokens'
import type { PaletteResultQualityClass } from '../../../../shared/palette-match/match-quality'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getProjectGroupHeaderKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { getDistinctProjectGroups } from '../../../../shared/project/groups/project-groups'
import { buildPaletteProjectTargets } from './palette-project-targets'
import type { ProjectGroupingModel } from '../../../../shared/sidebar-list/sections/project-section-grouping'

export type CmdJProjectGroupResult = {
  id: string
  kind: 'project-group'
  title: string
  description: string
  rowKey: string
  order: number
  keywords: string[]
}

export type CmdJProjectResult = {
  id: string
  kind: 'project'
  projectKey: string
  checkoutHostId?: ExecutionHostId
  title: string
  description: string
  rowKey: string
  repo: Repo
  order: number
  keywords: string[]
}

export type CmdJProjectSearchResult = CmdJProjectGroupResult | CmdJProjectResult

/** Ranked row plus the cross-section class that decides which palette section leads. */
export type CmdJRankedProjectSearchResult = CmdJProjectSearchResult & {
  qualityClass: PaletteResultQualityClass
}

type RankedProjectResult = {
  result: CmdJProjectSearchResult
  rule: number
  score: number
}

/** Only exact own-title matches signal decisive intent; generic project/repo aliases must not lead the whole section. */
function projectRuleQualityClass(rule: number): PaletteResultQualityClass {
  if (rule === 1) {
    return 'exact-intent'
  }
  return rule <= 4 ? 'visible-prefix' : 'partial-evidence'
}

const PROJECT_GROUP_ALIASES = ['group', 'repo group']
const PROJECT_ALIASES = ['project', 'repo']

function buildCmdJProjectSearchCandidates(
  {
    projectGroups,
    repos,
    projects,
    projectHostSetups,
    groupingSettings,
    renderableRepoKeys,
    defaultHostId = LOCAL_EXECUTION_HOST_ID
  }: {
    projectGroups: readonly ProjectGroup[]
    repos: readonly Repo[]
    projects: readonly Project[]
    projectHostSetups: readonly ProjectHostSetup[]
    groupingSettings?: ProjectGroupingSettings
    renderableRepoKeys?: ReadonlySet<string>
    defaultHostId?: ExecutionHostId
  },
  t: Translate = translate
): CmdJProjectSearchResult[] {
  const projectGrouping: ProjectGroupingModel = { projects, projectHostSetups, groupingSettings }
  const candidates: CmdJProjectSearchResult[] = []

  getDistinctProjectGroups(projectGroups).forEach((group, order) => {
    candidates.push({
      id: `project-group:${group.id}`,
      kind: 'project-group',
      title: group.name,
      description: t('auto.components.cmd.j.palette.project.results.repoGroup', 'Repo group'),
      rowKey: getProjectGroupHeaderKey(group.id),
      order,
      keywords: uniqueNormalizedCmdJPaletteKeywords([group.name, ...PROJECT_GROUP_ALIASES])
    })
  })

  const seenRowKeys = new Set<string>()
  const { targetsByRepoId, splitRepoIds } = buildPaletteProjectTargets(
    repos,
    projectGrouping,
    defaultHostId
  )
  repos.forEach((repo, repoIndex) => {
    const targets = targetsByRepoId.get(repo.id) ?? []
    const split = splitRepoIds.has(repo.id)
    const hostId = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
    const filterId = split ? getRepoHostIdentityForParts(repo.id, hostId) : repo.id
    const entry = targets.find((candidate) => candidate.filterId === filterId)
    if (!entry || (renderableRepoKeys && !renderableRepoKeys.has(filterId))) {
      return
    }
    const { target, key } = entry
    if (seenRowKeys.has(key)) {
      return
    }
    seenRowKeys.add(key)
    candidates.push({
      id: `project:${split ? encodeURIComponent(key) : key}`,
      kind: 'project',
      projectKey: key,
      ...(split ? { checkoutHostId: hostId } : {}),
      title: target.label,
      description: t('auto.components.cmd.j.palette.project.results.project', 'Project'),
      rowKey: target.key,
      repo: entry.repo,
      order: projectGroups.length + repoIndex,
      keywords: uniqueNormalizedCmdJPaletteKeywords([
        target.label,
        repo.displayName,
        ...PROJECT_ALIASES
      ])
    })
  })

  return candidates
}

export function hasCmdJProjectSearchCandidates(
  {
    projectGroups,
    repos,
    projects,
    projectHostSetups,
    groupingSettings,
    renderableRepoKeys,
    defaultHostId = LOCAL_EXECUTION_HOST_ID
  }: {
    projectGroups: readonly ProjectGroup[]
    repos: readonly Repo[]
    projects: readonly Project[]
    projectHostSetups: readonly ProjectHostSetup[]
    groupingSettings?: ProjectGroupingSettings
    renderableRepoKeys?: ReadonlySet<string>
    defaultHostId?: ExecutionHostId
  },
  t?: Translate
): boolean {
  return (
    buildCmdJProjectSearchCandidates(
      {
        projectGroups,
        repos,
        projects,
        projectHostSetups,
        groupingSettings,
        renderableRepoKeys,
        defaultHostId
      },
      t
    ).length > 0
  )
}

function projectRankingForCandidate(
  query: string,
  queryTokens: readonly string[],
  candidate: CmdJProjectSearchResult
): RankedProjectResult | null {
  const title = normalizeCmdJPaletteQuery(candidate.title)
  if (query === title) {
    return { result: candidate, rule: 1, score: 0 }
  }
  if (title.startsWith(query)) {
    return { result: candidate, rule: 2, score: 0 }
  }
  const aliasKeywords = candidate.kind === 'project-group' ? PROJECT_GROUP_ALIASES : PROJECT_ALIASES
  if (aliasKeywords.map(normalizeCmdJPaletteQuery).includes(query)) {
    return { result: candidate, rule: 3, score: 0 }
  }
  if (candidate.keywords.some((keyword) => keyword.startsWith(query))) {
    return { result: candidate, rule: 4, score: 0 }
  }
  const score = cmdJPaletteTokenScore(queryTokens, [candidate.title, ...candidate.keywords])
  return score > 0 ? { result: candidate, rule: 5, score } : null
}

function compareProjectRanked(a: RankedProjectResult, b: RankedProjectResult): number {
  if (a.rule !== b.rule) {
    return a.rule - b.rule
  }
  if (a.score !== b.score) {
    return b.score - a.score
  }
  if (a.result.order !== b.result.order) {
    return a.result.order - b.result.order
  }
  return a.result.id.localeCompare(b.result.id)
}

export function searchCmdJProjectResults(
  {
    query,
    projectGroups,
    repos,
    projects,
    projectHostSetups,
    groupingSettings,
    renderableRepoKeys,
    defaultHostId = LOCAL_EXECUTION_HOST_ID
  }: {
    query: string
    projectGroups: readonly ProjectGroup[]
    repos: readonly Repo[]
    projects: readonly Project[]
    projectHostSetups: readonly ProjectHostSetup[]
    groupingSettings?: ProjectGroupingSettings
    renderableRepoKeys?: ReadonlySet<string>
    defaultHostId?: ExecutionHostId
  },
  t?: Translate
): CmdJRankedProjectSearchResult[] {
  // Bound pasted queries before scanning potentially private project, repo or group names.
  if (isCmdJPaletteQueryTooLarge(query)) {
    return []
  }
  const normalizedQuery = normalizeCmdJPaletteQuery(query)
  // Require two characters (one for Han/Kana/Hangul) before adding broad project/group navigation targets.
  if (
    !isCmdJPaletteQueryLongEnough(normalizedQuery) ||
    isCmdJPaletteQueryOverTokenLimit(normalizedQuery)
  ) {
    return []
  }
  const queryTokens = uniqueCmdJPaletteQueryTokens(normalizedQuery)
  const isSingleCharacter = isCmdJPaletteSingleCharacterQuery(normalizedQuery)
  const candidates = buildCmdJProjectSearchCandidates(
    {
      projectGroups,
      repos,
      projects,
      projectHostSetups,
      groupingSettings,
      renderableRepoKeys,
      defaultHostId
    },
    t
  )
  return keepCmdJPaletteTitleStartCandidates(normalizedQuery, candidates)
    .map((candidate) => projectRankingForCandidate(normalizedQuery, queryTokens, candidate))
    .filter((entry): entry is RankedProjectResult => entry !== null)
    .sort(compareProjectRanked)
    .map((entry) => ({
      ...entry.result,
      qualityClass: isSingleCharacter ? 'partial-evidence' : projectRuleQualityClass(entry.rule)
    }))
}
