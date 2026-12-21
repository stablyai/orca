import {
  getAgentPaneExecutionHost,
  getAgentPanePtyId
} from '@/store/slices/agent-status/pane-authority/agent-pane-execution-host'
import {
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  parseRemoteRuntimePtyId,
  type RemoteRuntimePtyIdParts
} from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { agentRowStateDecaysAfter } from '../../../../../shared/agent-status/presentation/agent-row-decay-state'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { interactivePromptLabel } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { sayNativeChatApprovalTranslated } from '../../native-chat/prompts/native-chat-interactive-prompt'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type {
  DashboardCard,
  DashboardCardSubagent
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { DashboardAgentRow } from '../rows/dashboard-agent-row'
import { dashboardCardParentPaneKey } from '../rows/agent-row-lineage'
import { lastEnteredDoneAt } from '../rows/agent-finished-timestamp'
import { dashboardRowBucketProjection, readAgentRowTurnRecords } from '../rows/dashboard-row-bucket'
import { resolveDashboardCardTerminalInput } from './dashboard-card-terminal-input'
import type { DashboardClientHost } from './dashboard-client-host'
import type { DashboardCardContext } from './dashboard-card-context'
import {
  dashboardCardMapWorkspaceMetadata,
  type ActiveDashboardWorkspace
} from './dashboard-snapshot-workspaces'
import {
  boundedLabel,
  boundedLabelOrUndefined,
  nonEmpty,
  rowConversationName,
  rowTask
} from './dashboard-card-labels'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import type { selectTerminalLayoutsForWorktree } from '../../sidebar/workspace-card/activity/worktree-agent-row-selectors'
import type { selectRuntimePaneTitlesForWorktree } from '../../sidebar/workspace-card/activity/worktree-card-status-inputs'

function sshTargetForRemotePane(
  remote: RemoteRuntimePtyIdParts,
  entry: DashboardAgentRow['entry']
): string | undefined {
  const direct = parseAppSshPtyId(remote.handle)?.connectionId ?? entry.connectionId
  if (direct || !entry.terminalHandle) {
    return direct ?? undefined
  }
  // A restored layout can have just the relay id. Only trust the matching live handle.
  const live = parseRemoteRuntimePtyId(entry.terminalHandle)
  if (live?.environmentId && live.environmentId !== remote.environmentId) {
    return undefined
  }
  const ssh = parseAppSshPtyId(live?.handle ?? entry.terminalHandle)
  return ssh?.relayPtyId === remote.handle ? ssh.connectionId : undefined
}

/** The status projection groups by raw worktree id, which two hosts can share. */
export function dashboardRowWorkspaceResolver(
  state: DashboardSnapshotInput,
  choices: ActiveDashboardWorkspace[]
) {
  const stamps = new Map<string, ExecutionHostId>()
  for (const item of state.unifiedTabsByWorktree?.[choices[0].worktree.id] ?? []) {
    if (item.contentType === 'terminal' && item.executionHostId) {
      stamps.set(item.entityId, item.executionHostId)
    }
  }
  return (row: DashboardAgentRow) => {
    const { tab } = row
    const key = row.activationPaneKey ?? row.paneKey
    const entry = state.agentStatusByPaneKey.get(key) ?? row.entry
    const stamp = stamps.get(tab.id)
    const owner = getAgentPaneExecutionHost(state, key, entry, tab.ptyId, stamp)
    if (!owner) {
      return choices[0]
    }
    // A paired server can publish both its own and an SSH checkout with this id.
    const ptyId =
      owner === 'foreign' || owner.startsWith('runtime:')
        ? getAgentPanePtyId(state, key, entry, tab.ptyId)
        : null
    const remote = ptyId ? parseRemoteRuntimePtyId(ptyId) : null
    const target = remote && sshTargetForRemotePane(remote, entry)
    // Old remote:ssh:<target>@@<pty> ids put the SSH host in the owner slot.
    const legacySsh = remote?.environmentId?.startsWith('ssh:') ? remote.environmentId : null
    const checkout = target ? toSshExecutionHostId(target) : legacySsh
    if (checkout) {
      const candidates = choices.filter((w) => w.executionHostId === checkout)
      const candidate =
        candidates.find((w) => w.ownerHostId === owner) ??
        candidates.find((w) => w.ownerHostId === stamp) ??
        (owner === 'foreign' || legacySsh
          ? candidates.find((w) => w.ownerHostId.startsWith('runtime:'))
          : candidates.find((w) => w.ownerHostId === checkout)) ??
        candidates[0]
      if (candidate) {
        return candidate
      }
    }
    const stampedCheckout = stamp?.startsWith('ssh:') ? stamp : owner
    return (
      choices.find((w) => w.ownerHostId === owner && w.executionHostId === stampedCheckout) ??
      choices.find((w) => w.executionHostId === owner) ??
      choices.find((w) => w.ownerHostId === owner) ??
      choices.find((w) => w.executionHostId === stamp && stamp !== 'local') ??
      choices.find((w) => w.ownerHostId === stamp && stamp !== 'local') ??
      (remote && owner === 'foreign'
        ? choices.find((w) => w.executionHostId.startsWith('runtime:'))
        : undefined) ??
      choices.find((w) => w.executionHostId !== 'local') ??
      choices[0]
    )
  }
}

export function buildDashboardSnapshotCard(args: {
  state: DashboardSnapshotInput
  workspace: ActiveDashboardWorkspace
  row: DashboardAgentRow
  includeCardDetails: boolean
  context: DashboardCardContext | undefined
  subagents: DashboardCardSubagent[] | undefined
  clientHost: DashboardClientHost
  terminalLayoutsByTabId: ReturnType<typeof selectTerminalLayoutsForWorktree>
  paneTitlesByTabId: ReturnType<typeof selectRuntimePaneTitlesForWorktree>
}): DashboardCard {
  const {
    state,
    workspace,
    row,
    includeCardDetails,
    context,
    subagents,
    clientHost,
    terminalLayoutsByTabId,
    paneTitlesByTabId
  } = args
  const { worktree } = workspace
  const worktreeId = worktree.id
  const parentWorktreeId = worktree.parentWorktreeId
  const turnRecords = readAgentRowTurnRecords(state)
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  // Title-derived rows contain synthetic prompt/message labels, not real conversation; startedAt=0 distinguishes them.
  const { isTitleDerived, dotState, workingMode, unseen, bucket } = dashboardRowBucketProjection(
    row,
    turnRecords
  )
  const routingPaneKey = row.activationPaneKey ?? row.paneKey
  const parsed = parsePaneKey(routingPaneKey)
  const tabId = parsed?.tabId ?? row.tab.id
  const leafId = parsed?.leafId ?? null
  const layoutPtyId =
    (leafId ? terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId] : undefined) ?? null
  // Layouts survive restarts; advertise preview PTYs only when the live ptyIdsByTabId set still contains them.
  const ptyId =
    layoutPtyId && (state.ptyIdsByTabId?.[tabId] ?? []).includes(layoutPtyId) ? layoutPtyId : null
  // Only live preview-capable cards need host resolution; count-only sidebar rebuilds must skip that cost.
  const terminalInput =
    ptyId && includeCardDetails
      ? resolveDashboardCardTerminalInput(state, {
          ptyId,
          worktreeId,
          paneKey: routingPaneKey,
          cwd: row.tab.startupCwd ?? worktree.path,
          shellOverride: row.tab.shellOverride,
          launchAgent: row.tab.launchAgent,
          clientPlatform: clientHost.platform,
          userAgent: clientHost.userAgent,
          osRelease: clientHost.osRelease
        })
      : null
  const finishedAt = lastEnteredDoneAt(row)
  const hostMetadata = includeCardDetails
    ? dashboardCardMapWorkspaceMetadata(
        workspace,
        ptyId,
        terminalInput ?? undefined,
        clientHost.platform
      )
    : undefined

  const card: DashboardCard = {
    paneKey: row.paneKey,
    ptyId,
    agentType: row.agentType,
    bucket,
    dotState,
    verdict: agentVerdictDisplayMark(row.entry) ?? undefined,
    ...(workingMode ? { workingMode } : {}),
    task: isTitleDerived ? '' : rowTask(row),
    repoId: workspace.projectId,
    worktreeId,
    tabId,
    leafId,
    repoName: boundedLabel(workspace.projectName),
    worktreeName: boundedLabel(worktree.displayName),
    ...(includeCardDetails
      ? {
          parentPaneKey: dashboardCardParentPaneKey(row),
          ...(parentWorktreeId ? { parentWorktreeId } : {}),
          ...hostMetadata
        }
      : {}),
    workspaceStatusId: context?.workspaceStatus.id,
    workspaceStatusLabel: context?.workspaceStatus.label,
    workspaceStatusColor: context?.workspaceStatus.color,
    hasReview: context ? context.hasReview || context.review !== undefined : undefined,
    review: context?.review,
    subagents: subagents,
    lastUserMessage: isTitleDerived ? undefined : nonEmpty(row.entry.prompt),
    lastAgentMessage: isTitleDerived ? undefined : nonEmpty(row.entry.lastAssistantMessage),
    startedAt: row.startedAt,
    finishedAt,
    stateChangedAt: row.entry.stateStartedAt || row.startedAt,
    statusUpdatedAt: row.entry.updatedAt,
    statusDecaysAt: agentRowStateDecaysAfter(row.entry),
    unseen,
    askSummary:
      bucket === 'attention'
        ? interactivePromptLabel(
            row.entry.interactivePrompt,
            row.entry.toolName,
            row.agentType,
            sayNativeChatApprovalTranslated
          )
        : undefined,
    conversationName: boundedLabelOrUndefined(
      rowConversationName(
        row,
        generatedTitlesEnabled,
        terminalLayoutsByTabId[row.tab.id],
        paneTitlesByTabId[row.tab.id],
        state.chatNames,
        state.unifiedTabsByWorktree
      )
    ),
    ...(terminalInput ? { terminalInput } : {})
  }
  return card
}
