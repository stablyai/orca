import { botOfFolders } from '@/components/bots/workspaces/use-worktree-bot'
import { botRefKey } from '@/lib/bot-hosts'
import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getAgentPaneExecutionHost } from '@/store/slices/agent-status/pane-authority/agent-pane-execution-host'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { Bot } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { DashboardCardBot } from '#shared/agent-status/presentation/dashboard-snapshot'
import type { Translate } from '@/i18n/use-translate'
import type { DashboardSnapshotInput, DashboardSnapshotState } from './build-dashboard-snapshot'
import type { DashboardBotLineage } from './dashboard-bot-lineage'
import type {
  ActiveDashboardWorkspace,
  buildDashboardHostLabelLookup
} from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import { boundedLabel } from './dashboard-card-labels'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { getOrcaDispatchTaskId } from '#shared/agent-status/presentation/agent-row-primary-text'
import { dashboardWorkerOrigin } from './dashboard-worker-origin'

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

export function dashboardBotKey(bot: Bot): string {
  return JSON.stringify(botRefKey(bot))
}

export function dashboardBotMetadata(
  bot: Bot,
  hostLabels: ReturnType<typeof buildDashboardHostLabelLookup>,
  t?: Translate
): DashboardCardBot {
  return {
    key: dashboardBotKey(bot),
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
  twins: readonly ActiveDashboardWorkspace[] | undefined,
  workspaceBot: DashboardCardBot | undefined,
  hostLabels: ReturnType<typeof buildDashboardHostLabelLookup> | null,
  t?: Translate
): DashboardCardBot | undefined | null {
  if (!hostLabels) {
    return workspaceBot
  }
  const owner = resolveDashboardRowOwner(state, state.botLineage, workspace, row, twins)
  if (owner === 'workspace') {
    // Another Bot's unread tree may own a worker running in this workspace.
    return row.entry.orchestration && !state.botLineage?.treesReady ? undefined : workspaceBot
  }
  if (!owner) {
    return owner
  }
  const bot = dashboardBotMetadata(owner, hostLabels, t)
  if (state.settings?.experimentalAgentDashboardHiddenBotKeys?.includes(bot.key)) {
    bot.hiddenByDefault = true
  }
  return bot
}

function hasBotParent(
  lineage: DashboardBotLineage | undefined,
  id: string,
  workspaceHost: ReturnType<typeof getWorktreeExecutionHostId>,
  stampedHost: ReturnType<typeof getWorktreeExecutionHostId> | undefined
): boolean {
  if (!lineage) {
    return false
  }
  // A stale tab stamp can disagree with the pane's actual host.
  return (
    lineage.parents.has(botRefKey({ hostId: stampedHost ?? workspaceHost, id })) ||
    (stampedHost !== undefined &&
      stampedHost !== workspaceHost &&
      lineage.parents.has(botRefKey({ hostId: workspaceHost, id })))
  )
}

/** null skips a duplicate workspace. Only a proven Bot owner can hide a row. */
export function resolveDashboardRowOwner(
  state: Parameters<typeof getAgentPaneExecutionHost>[0] &
    Pick<DashboardSnapshotState, 'agentStatusByPaneKey' | 'workspaceLineageByChildKey'>,
  botLineage: DashboardBotLineage | undefined,
  workspace: ActiveDashboardWorkspace,
  row: DashboardAgentRow,
  twins: readonly ActiveDashboardWorkspace[] | undefined
): Bot | 'workspace' | undefined | null {
  if (!twins && !botLineage) {
    return 'workspace'
  }
  const context = row.entry.orchestration
  const workspaceHost = getWorktreeExecutionHostId(workspace.worktree, workspace.repo ?? undefined)
  const taskId =
    botLineage && !context && row.entry.prompt ? getOrcaDispatchTaskId(row.entry.prompt) : null
  const stampedHost = state.unifiedTabsByWorktree?.[workspace.worktree.id]?.find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === row.tab.id
  )?.executionHostId
  if (
    !twins &&
    !context &&
    !taskId &&
    !hasBotParent(botLineage, row.paneKey, workspaceHost, stampedHost)
  ) {
    return 'workspace'
  }
  const paneKey = row.activationPaneKey ?? row.paneKey
  const paneHost = getAgentPaneExecutionHost(
    state,
    paneKey,
    state.agentStatusByPaneKey.get(paneKey) ??
      state.agentStatusByPaneKey.get(row.paneKey) ??
      row.entry,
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
  if (!botLineage || !paneHost || paneHost === 'foreign') {
    return 'workspace'
  }
  let owner = context
    ? botLineage.dispatches.get(botRefKey({ hostId: paneHost, id: context.dispatchId }))
    : undefined
  if (owner === undefined && context?.parentPaneKey) {
    owner = botLineage.parents.get(botRefKey({ hostId: paneHost, id: context.parentPaneKey }))
  }
  if (owner === undefined) {
    owner = botLineage.parents.get(botRefKey({ hostId: paneHost, id: row.paneKey }))
  }
  if (owner === undefined && taskId && paneHost === workspaceHost) {
    const origin = dashboardWorkerOrigin(state, workspace.worktree)
    if (origin?.taskId === taskId) {
      const creator = botLineage.parents.get(
        botRefKey({ hostId: paneHost, id: chatPaneKey(origin.creator) })
      )
      if (!workspace.worktree.botOwner || workspace.worktree.botOwner.botId === creator?.id) {
        owner = creator
      }
    }
  }
  return owner === null ? undefined : (owner ?? 'workspace')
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
