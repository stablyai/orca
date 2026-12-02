import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectWorkspaceAgentTaskGroups } from '@/store/slices/ui/agent-task-group-source'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { readNewAgentTabDefault } from '@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import { agentTaskGroupWorkspaceKey } from '@/components/sidebar/workspace-card/task-groups/agent-task-group-workspace-key'
import {
  fileLaunchInTaskGroup,
  taskGroupFolderLaunchArgs
} from '@/components/sidebar/workspace-card/task-groups/agent-task-group-chat-filing'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Office, OfficeSession } from '../../../../shared/offices/office-record'
import {
  MAX_OFFICE_PROMPT_EARLIER_TURNS,
  officeBotPrompt,
  officeMemberPrompt,
  type OfficeEarlierTurn
} from '../../../../shared/offices/office-prompt'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { findOfficeWorktree } from './office-runs-in'

export type OfficeSendFailure = 'no-workspace' | 'workspace-missing' | 'no-agents' | 'empty'

type Target = { agent: TuiAgent; role: OfficeSession['role']; prompt: string }

/**
 * The office's workspace as this device lists it on the office's host, with the task group still
 * there, if any. A workspace this device cannot pin to one host counts as missing.
 */
export function resolveOfficeRunsIn(
  state: AppState,
  office: Office
): {
  worktreeId: string
  executionHostId: ExecutionHostId | undefined
  taskGroup: { id: string; name: string; folderPath?: string } | null
} | null {
  if (!office.runsIn) {
    return null
  }
  const worktree = findOfficeWorktree(
    state,
    office.runsIn.worktreeId,
    office.runsIn.executionHostId
  )
  if (!worktree) {
    return null
  }
  const groups = selectWorkspaceAgentTaskGroups(state, worktree.id, worktree.hostId)?.groups ?? []
  const group = groups.find((candidate) => candidate.id === office.runsIn?.taskGroupId)
  return {
    worktreeId: worktree.id,
    executionHostId: worktree.hostId,
    taskGroup: group
      ? {
          id: group.id,
          name: group.name,
          ...(group.folderPath ? { folderPath: group.folderPath } : {})
        }
      : null
  }
}

/** The office's recent posts and what its bot said back, read from each bot chat's status feed. */
function earlierTurns(state: AppState, office: Office): OfficeEarlierTurn[] {
  return office.posts.slice(-MAX_OFFICE_PROMPT_EARLIER_TURNS).map((post) => {
    const bot = post.sessions.find((session) => session.role === 'bot' && !session.terminalTabId)
    const entry = bot
      ? state.agentStatusByPaneKey.projection.row(chatPaneKey(bot.sessionId))?.entry
      : undefined
    const reply = entry
      ? entry.lastAssistantMessageIsToolOutput
        ? (entry.lastCompletedAssistantMessage ?? '')
        : entry.lastAssistantMessage || entry.lastCompletedAssistantMessage || ''
      : ''
    return { text: post.text, reply }
  })
}

function targetsFor(
  state: AppState,
  office: Office,
  worktreeId: string,
  taskGroupName: string | null,
  to: readonly TuiAgent[] | null,
  text: string
): Target[] {
  const members = office.members.filter(
    (member) => member.enabled && (!to || to.includes(member.agent))
  )
  if (office.bot.mode !== 'off') {
    const agent = office.bot.agent ?? readNewAgentTabDefault(state, worktreeId)
    if (!agent) {
      return []
    }
    return [
      {
        agent,
        role: 'bot',
        prompt: officeBotPrompt({
          officeName: office.name,
          mode: office.bot.mode,
          memberLabels: members.map((member) => ({
            agent: member.agent,
            label: formatAgentTypeLabel(member.agent)
          })),
          taskGroupName,
          text,
          earlier: earlierTurns(state, office)
        })
      }
    ]
  }
  return members.map((member) => ({
    agent: member.agent,
    role: 'member',
    prompt: officeMemberPrompt({
      officeName: office.name,
      agentLabel: formatAgentTypeLabel(member.agent),
      otherLabels: members
        .filter((other) => other.agent !== member.agent)
        .map((other) => formatAgentTypeLabel(other.agent)),
      text
    })
  }))
}

/**
 * Posts to the office and starts the sessions the post goes to: the Orca Bot's lead session when
 * it takes part, otherwise one per enabled member (or the ones picked). Each runs in the office's
 * workspace, filed under its task group, without leaving the office.
 */
export function sendOfficePost(args: {
  officeId: string
  text: string
  /** Null: every enabled member. */
  to: readonly TuiAgent[] | null
}): { ok: true } | { ok: false; failure: OfficeSendFailure } {
  const state = useAppStore.getState()
  const office = state.offices.find((candidate) => candidate.id === args.officeId)
  const text = args.text.trim()
  if (!office || !text) {
    return { ok: false, failure: 'empty' }
  }
  if (!office.runsIn) {
    return { ok: false, failure: 'no-workspace' }
  }
  const runsIn = resolveOfficeRunsIn(state, office)
  if (!runsIn) {
    return { ok: false, failure: 'workspace-missing' }
  }
  const targets = targetsFor(
    state,
    office,
    runsIn.worktreeId,
    runsIn.taskGroup?.name ?? null,
    args.to,
    text
  )
  if (targets.length === 0) {
    return { ok: false, failure: 'no-agents' }
  }
  const postId = state.addOfficePost(office.id, text)
  if (!postId) {
    return { ok: false, failure: 'empty' }
  }
  for (const target of targets) {
    startOfficeSession({ officeId: office.id, postId, runsIn, target })
  }
  return { ok: true }
}

function startOfficeSession(args: {
  officeId: string
  postId: string
  runsIn: NonNullable<ReturnType<typeof resolveOfficeRunsIn>>
  target: Target
}): void {
  const { runsIn, target } = args
  const outcome = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    agent: target.agent,
    worktreeId: runsIn.worktreeId,
    prompt: target.prompt,
    launchSource: 'sidebar',
    // Pin the workspace's host, and start in the task group's folder as the group's own + does.
    ...(runsIn.executionHostId ? { workspaceExecutionHostId: runsIn.executionHostId } : {}),
    ...taskGroupFolderLaunchArgs(runsIn.taskGroup?.folderPath, runsIn.executionHostId),
    // The office stays in front; the session shows in the sidebar and opens from the office.
    activate: false
  })
  if (!outcome || 'refused' in outcome) {
    return
  }
  if (runsIn.taskGroup) {
    fileLaunchInTaskGroup({
      outcome,
      worktreeId: runsIn.worktreeId,
      workspaceKey: agentTaskGroupWorkspaceKey(runsIn.worktreeId, runsIn.executionHostId),
      groupId: runsIn.taskGroup.id
    })
  }
  const record = (sessionId: string, terminalTabId?: string): void =>
    useAppStore.getState().addOfficePostSession(args.officeId, args.postId, {
      sessionId,
      agent: target.agent,
      role: target.role,
      worktreeId: runsIn.worktreeId,
      ...(runsIn.executionHostId ? { executionHostId: runsIn.executionHostId } : {}),
      startedAt: Date.now(),
      ...(terminalTabId ? { terminalTabId } : {})
    })
  if (outcome.structuredSettlement) {
    void outcome.structuredSettlement.then(
      (settled) => {
        if (settled.kind === 'structured' || settled.kind === 'visibility-unknown') {
          record(settled.sessionId)
        }
      },
      () => {}
    )
    return
  }
  const recordTerminal = (tabId: string): void => record(`terminal:${tabId}`, tabId)
  if (outcome.surface.kind !== 'host-published') {
    recordTerminal(outcome.surface.tabId)
  } else if (outcome.terminalCompletion) {
    // A web-hosted terminal reports its tab once its host has created it.
    void outcome.terminalCompletion.then(
      (done) => {
        if (done.outcome.status === 'created' && done.tabId) {
          recordTerminal(done.tabId)
        }
      },
      () => {}
    )
  }
}
