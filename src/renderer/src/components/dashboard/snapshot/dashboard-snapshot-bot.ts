import { botOfFolders } from '@/components/bots/use-worktree-bot'
import { botRefKey } from '@/lib/bot-hosts'
import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getAgentPaneExecutionHost } from '@/store/slices/agent-status/pane-authority/agent-pane-execution-host'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { DashboardAgentRow } from '../rows/dashboard-agent-row'
import type { Bot } from '../../../../../shared/bot-types'
import { resolveWorkspaceAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { DashboardCardBot } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { Translate } from '@/i18n/use-translate'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import type {
  ActiveDashboardWorkspace,
  buildDashboardHostLabelLookup
} from './dashboard-snapshot-workspaces'
import { boundedLabel } from './dashboard-card-labels'

export function resolveDashboardSnapshotBot(
  { botCatalog, botFolderAncestors }: DashboardSnapshotInput,
  { worktree, repo }: ActiveDashboardWorkspace,
  hostLabels: ReturnType<typeof buildDashboardHostLabelLookup>,
  t?: Translate
): DashboardCardBot | undefined {
  if (!botCatalog?.length) {
    return undefined
  }
  const host = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  const ancestors = botFolderAncestors?.get(getWorktreeHostIdentity(worktree))
  const bot =
    resolveWorkspaceAgent(botCatalog, worktree.id, host)?.agent ??
    (ancestors ? botOfFolders(ancestors, botCatalog) : null)
  return bot ? dashboardBotMetadata(bot, hostLabels, t) : undefined
}

export function dashboardBotMetadata(
  bot: Bot,
  hostLabels: ReturnType<typeof buildDashboardHostLabelLookup>,
  t?: Translate
): DashboardCardBot {
  return {
    key: JSON.stringify(botRefKey(bot)),
    name: boundedLabel(bot.name),
    hostLabel: boundedLabel(
      hostLabels.get(bot.hostId) ?? getTranslatedExecutionHostLabel(bot.hostId, t)
    )
  }
}

export function resolveDashboardRowBot(
  state: DashboardSnapshotInput,
  workspace: ActiveDashboardWorkspace,
  row: DashboardAgentRow,
  entry: AgentStatusEntry,
  twins: readonly ActiveDashboardWorkspace[] | undefined,
  workspaceBot: DashboardCardBot | undefined,
  hostLabels: ReturnType<typeof buildDashboardHostLabelLookup> | null,
  t?: Translate
): DashboardCardBot | undefined | null {
  const context = state.botLineage ? row.entry.orchestration : undefined
  if (!twins && !context) {
    return workspaceBot
  }
  const stampedHost = state.unifiedTabsByWorktree?.[workspace.worktree.id]?.find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === row.tab.id
  )?.executionHostId
  const workspaceHost = getWorktreeExecutionHostId(workspace.worktree, workspace.repo ?? undefined)
  const paneHost = getAgentPaneExecutionHost(
    state,
    row.activationPaneKey ?? row.paneKey,
    entry,
    row.tab.ptyId,
    stampedHost ?? (twins ? undefined : workspaceHost)
  )
  if (twins) {
    const owner = dashboardWorkspaceForPaneHost(twins, paneHost)
    if ((owner ?? twins[0]) !== workspace) {
      return null
    }
    if (!owner) {
      return undefined
    }
  }
  if (!context || !hostLabels || !paneHost || paneHost === 'foreign') {
    return workspaceBot
  }
  const dispatch = state.botLineage?.dispatches.get(
    botRefKey({ hostId: paneHost, id: context.dispatchId })
  )
  const owner =
    dispatch === undefined && context.parentPaneKey
      ? state.botLineage?.parents.get(botRefKey({ hostId: paneHost, id: context.parentPaneKey }))
      : dispatch
  return owner
    ? dashboardBotMetadata(owner, hostLabels, t)
    : owner === null
      ? undefined
      : workspaceBot
}

function dashboardWorkspaceForPaneHost(
  workspaces: readonly ActiveDashboardWorkspace[],
  host: ReturnType<typeof getAgentPaneExecutionHost>
): ActiveDashboardWorkspace | undefined {
  if (!host || host === 'foreign') {
    return undefined
  }
  const exact = workspaces.filter(
    ({ worktree, repo }) => getWorktreeExecutionHostId(worktree, repo ?? undefined) === host
  )
  if (exact.length > 0) {
    const [first] = exact
    if (!exact.every((workspace) => workspace.projectId === first.projectId)) {
      return undefined
    }
    // A paired workspace can be listed under both copies of its project.
    return exact.find(({ repo }) => repo && getRepoExecutionHostId(repo) === host) ?? first
  }
  const aliases = workspaces.filter(({ worktree, repo }) =>
    isExecutionHostAliasForWorktree(host, {
      hostId: getWorktreeExecutionHostId(worktree, repo ?? undefined),
      runtimeOwnerEnvironmentId: worktree.runtimeOwnerEnvironmentId
    })
  )
  return aliases.length === 1 ? aliases[0] : undefined
}
