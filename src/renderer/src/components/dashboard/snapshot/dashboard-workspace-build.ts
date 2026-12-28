import type { Translate } from '@/i18n/use-translate'
import type {
  ActiveDashboardWorkspace,
  buildDashboardHostLabelLookup
} from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../shared/collections/structural-value-equality'
import { selectTerminalLayoutsForWorktree } from '@/lib/workspace/activity/worktree-agent-row-selectors'
import { selectRuntimePaneTitlesForWorktree } from '../../sidebar/workspace-card/activity/worktree-card-status-inputs'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import { resolveDashboardCardContext } from './dashboard-card-context'
import type { ShownTabTitles } from './dashboard-card-labels'
import type { DashboardClientHost } from './dashboard-client-host'
import { resolveDashboardRowBot, resolveDashboardSnapshotBot } from './dashboard-snapshot-bot'
import { buildDashboardSnapshotCard } from './dashboard-snapshot-card'
import type { DashboardWorkspaceBuild } from './dashboard-snapshot-reuse'
import { groupSubagentsByParentPaneKey } from './dashboard-subagent-cards'

type DashboardRowBuild =
  DashboardWorkspaceBuild['rows'] extends Map<string, infer Row> ? Row : never

export type DashboardWorkspaceInputs = {
  state: DashboardSnapshotInput
  includeCardDetails: boolean
  clientHost: DashboardClientHost
  shownTabTitles: ShownTabTitles | undefined
  botHostLabels: ReturnType<typeof buildDashboardHostLabelLookup> | null
  t: Translate | undefined
}

/** Whether nothing this row's card shows has changed since it was built. */
function isRowUnchanged(
  prior: DashboardRowBuild,
  { row, status, activationStatus }: Omit<DashboardRowBuild, 'card'>,
  subagents: DashboardRowBuild['card']['subagents'],
  changedKeys: ReadonlySet<string> | undefined
): boolean {
  return (
    prior.row === row &&
    prior.status === status &&
    prior.activationStatus === activationStatus &&
    !changedKeys?.has(row.paneKey) &&
    !changedKeys?.has(row.activationPaneKey ?? '') &&
    equal(subagents, prior.card.subagents)
  )
}

/** Builds one workspace's cards, keeping each unchanged card of its previous build. */
export function buildDashboardWorkspace(
  workspace: ActiveDashboardWorkspace,
  inputs: DashboardWorkspaceInputs,
  occurrences: ActiveDashboardWorkspace[] | undefined,
  previous?: DashboardWorkspaceBuild,
  changedKeys?: ReadonlySet<string>
): DashboardWorkspaceBuild {
  const { state, includeCardDetails, clientHost, shownTabTitles, t } = inputs
  const { repo, worktree } = workspace
  const { botHostLabels } = inputs
  const bot = previous
    ? previous.bot
    : botHostLabels
      ? resolveDashboardSnapshotBot(state, workspace, botHostLabels, t)
      : undefined
  const twins = botHostLabels && occurrences && occurrences.length > 1 ? occurrences : undefined
  const terminalLayoutsByTabId = selectTerminalLayoutsForWorktree(state, worktree.id)
  const paneTitlesByTabId = selectRuntimePaneTitlesForWorktree(state, worktree.id)
  const statuses = state.agentStatusByPaneKey
  const rows = statuses.projection.list(worktree.id)
  const subagentsByParentPaneKey = includeCardDetails
    ? groupSubagentsByParentPaneKey(rows)
    : undefined
  const resolveContext = () =>
    includeCardDetails ? resolveDashboardCardContext(state, repo, worktree, t) : undefined
  const context = previous ? previous.context : resolveContext()

  const cards: DashboardWorkspaceBuild['cards'] = []
  const builtRows: DashboardWorkspaceBuild['rows'] = new Map()
  for (const row of rows) {
    // Child rows have no pane of their own; the board lists top-level agents.
    if (row.rowSource === 'subagent') {
      continue
    }
    const rowBot = resolveDashboardRowBot(state, workspace, row, twins, bot, botHostLabels, t)
    if (rowBot === null) {
      continue
    }
    const sources = {
      row,
      status: statuses.get(row.paneKey),
      activationStatus: row.activationPaneKey ? statuses.get(row.activationPaneKey) : undefined
    }
    const subagents = subagentsByParentPaneKey?.get(row.paneKey)
    const prior = previous?.rows.get(row.paneKey)
    const built =
      prior &&
      prior.card.bot?.key === rowBot?.key &&
      prior.card.bot?.hiddenByDefault === rowBot?.hiddenByDefault &&
      isRowUnchanged(prior, sources, subagents, changedKeys)
        ? prior
        : {
            ...sources,
            card: buildDashboardSnapshotCard({
              state,
              workspace,
              row,
              includeCardDetails,
              context,
              subagents,
              clientHost,
              terminalLayoutsByTabId,
              paneTitlesByTabId,
              shownTabTitles
            })
          }
    if (built !== prior && rowBot) {
      built.card.bot = rowBot
    }
    cards.push(built.card)
    builtRows.set(row.paneKey, built)
  }
  return { start: previous?.start ?? 0, cards, rows: builtRows, context, bot }
}
