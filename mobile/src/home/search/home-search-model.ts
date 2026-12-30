// Feed's search across every paired computer, ranked by desktop Cmd+K's matcher.
import {
  buildPaletteTabDocument,
  type PaletteTabDocumentInput
} from '../../../../src/shared/palette-match/tab-document'
import {
  comparePaletteTabResults,
  type PaletteTabRankInputs,
  matchPaletteTabDocument,
  preparePaletteTabQuery
} from '../../../../src/shared/palette-match/tab-match'
import {
  createPaletteSearchContext,
  preparePaletteActivity
} from '../../../../src/shared/palette-match/palette-ranking'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { routeExecutionHostOf } from '../../worktree/row-presentation/host-list-highlight'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { shortBranchName } from '../../worktree/row-presentation/worktree-display-name'

/** Each section shows at most this many; more typing narrows it. */
export const HOME_SEARCH_SECTION_LIMIT = 8

export type HomeSearchWorkspace = {
  key: string
  hostId: string
  hostLabel: string
  worktreeId: string
  displayName: string
  repo: string
  branch: string
  executionHost?: ExecutionHostId
  activityAt: number
}

export type HomeSearchResults = {
  bots: readonly HomeBotRow[]
  workspaces: readonly HomeSearchWorkspace[]
  agents: readonly AgentListRow[]
}

export type HomeSearchInput = {
  now: number
  bots: readonly HomeBotRow[]
  /** Paired computers in Home's order. */
  hosts: readonly { id: string; name: string }[]
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo | undefined>>
  /** Every agent row Home lists, including workers. */
  agents: readonly AgentListRow[]
}

export const EMPTY_RESULTS: HomeSearchResults = { bots: [], workspaces: [], agents: [] }

/** A computer's workspaces from its live read, minus archived ones and bots' homes (bots list those). */
export function homeSearchWorkspaces(
  hosts: HomeSearchInput['hosts'],
  worktreeInfo: HomeSearchInput['worktreeInfo'],
  bots: readonly HomeBotRow[]
): HomeSearchWorkspace[] {
  const keyOf = (host: string, executionHost: string | undefined, id: string) =>
    `${host}\u0000${executionHost ?? LOCAL_EXECUTION_HOST_ID}\u0000${id}`
  const botHomes = new Set<string>()
  for (const row of bots) {
    if (row.kind !== 'shared') {
      const home = botHomeWorktreeId(row.kind === 'bot' ? row.bot : row.group)
      botHomes.add(keyOf(row.pairedHostId, row.executionHost, home))
    }
  }
  return hosts.flatMap((host) =>
    (worktreeInfo[host.id]?.rows ?? [])
      .filter(
        (row) =>
          !row.isArchived &&
          !row.idleCompanion &&
          !botHomes.has(keyOf(host.id, row.hostId, row.worktreeId))
      )
      .map((row) => {
        const executionHost = routeExecutionHostOf(row.hostId)
        const branch = shortBranchName(row.branch)
        return {
          key: keyOf(host.id, row.hostId, row.worktreeId),
          hostId: host.id,
          hostLabel: host.name,
          worktreeId: row.worktreeId,
          displayName: row.displayName || branch || row.repo,
          repo: row.repo,
          branch,
          ...(executionHost ? { executionHost } : {}),
          activityAt: row.lastActivityAt ?? 0
        }
      })
  )
}

function indexSection<T>(
  items: readonly T[],
  now: number,
  describe: (item: T) => PaletteTabDocumentInput & { activityAt: number }
) {
  const context = createPaletteSearchContext(now)
  const entries = items.map((item, positionScore) => {
    const fields = describe(item)
    return {
      item,
      positionScore,
      identity: fields.id,
      activity: preparePaletteActivity(fields.activityAt, context),
      document: buildPaletteTabDocument(fields)
    }
  })
  return (query: NonNullable<ReturnType<typeof preparePaletteTabQuery>>) => {
    const ranked: (PaletteTabRankInputs & { item: T })[] = []
    for (const { document, item, positionScore, identity, activity } of entries) {
      const match = matchPaletteTabDocument(document, query)
      if (match) {
        ranked.push({ item, positionScore, identity, activity, rank: match.rank })
      }
    }
    return ranked
      .sort(comparePaletteTabResults)
      .slice(0, HOME_SEARCH_SECTION_LIMIT)
      .map((entry) => entry.item)
  }
}

/** Only built during search, reused across edits until Home's data changes. */
export function createHomeSearch(input: HomeSearchInput): (text: string) => HomeSearchResults {
  if (!Number.isFinite(input.now) || input.now <= 0) {
    return () => EMPTY_RESULTS
  }
  const names = new Map(input.hosts.map((host) => [host.id, host.name]))
  const sections = {
    bots: indexSection(input.bots, input.now, (row) => ({
      id: row.key,
      title: row.title,
      secondaryTexts: [],
      worktreeName: '',
      branch: '',
      repoName: '',
      workspaceLabel: row.hostLabel,
      activityAt: row.activityAt
    })),
    workspaces: indexSection(
      homeSearchWorkspaces(input.hosts, input.worktreeInfo, input.bots),
      input.now,
      (row) => ({
        id: row.key,
        title: row.displayName,
        secondaryTexts: [],
        worktreeName: '',
        branch: row.branch,
        repoName: row.repo,
        workspaceLabel: row.hostLabel,
        activityAt: row.activityAt
      })
    ),
    agents: indexSection(input.agents, input.now, (row) => ({
      id: row.key,
      title: row.title,
      secondaryTexts: [],
      worktreeName: row.entry.workspaceName,
      branch: shortBranchName(row.entry.branch),
      repoName: row.entry.repo,
      workspaceLabel: names.get(row.hostId) ?? '',
      activityAt: row.timeAt
    }))
  }
  return (text) => {
    const query = preparePaletteTabQuery(text)
    return query
      ? {
          bots: sections.bots(query),
          workspaces: sections.workspaces(query),
          agents: sections.agents(query)
        }
      : EMPTY_RESULTS
  }
}
