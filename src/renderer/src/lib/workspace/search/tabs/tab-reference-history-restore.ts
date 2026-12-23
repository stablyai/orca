import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  isAiVaultSessionResumableContent,
  type AiVaultAgent,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { useAppStore } from '@/store/index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { openBotHome } from '@/lib/bot-home-open'
import { isBotHomeTabOwnedLocally, routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import {
  isWorkspaceOwnedByThisWindow,
  routeWorkspaceSelectionToOwner
} from '@/lib/workspace/ownership/window-ownership-client'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import {
  notifyAiVaultSessionPreparationFailure,
  resolveAiVaultSessionLaunchTargetOrNotify
} from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import { resolveAiVaultHistorySessionResumeState } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume'
import { resolveAiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import {
  dropDeletedRemoteResumeCwd,
  prepareAiVaultSessionForTerminalResume
} from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { buildAiVaultResumeStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { describeAiVaultResumeFailure } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'

const pendingCliResumes = new Set<string>()

function resumeHostForWorktree(worktreeId: string): ExecutionHostId {
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), worktreeId)
  return environmentId ? toRuntimeExecutionHostId(environmentId) : LOCAL_EXECUTION_HOST_ID
}

/**
 * Restore a structured chat session from Cmd+J, preserving Bot window/view routing for
 * single-bot workspaces and passing the probed host target for paired servers.
 */
export async function restoreStructuredSessionFromPalette(args: {
  sessionId: string
  workspaceId: string
  agent?: AiVaultAgent
  executionHostId?: ExecutionHostId
  target?: RuntimeClientTarget
}): Promise<boolean> {
  const hostId = args.executionHostId ?? LOCAL_EXECUTION_HOST_ID
  if (args.workspaceId && !isBotGroupMemberSession(args.sessionId)) {
    const bot = readHostBots(hostId).find(
      (candidate) => folderWorkspaceKey(candidate.folderWorkspaceId) === args.workspaceId
    )
    if (bot) {
      if (!isBotHomeTabOwnedLocally(bot)) {
        routeBotOpen(bot, { kind: 'chat', sessionId: args.sessionId })
        return true
      }
      openBotHome(bot)
    }
  }

  if (args.workspaceId) {
    return activateAiVaultStructuredSession(
      {
        structuredSession: {
          sessionId: args.sessionId,
          workspaceId: args.workspaceId
        },
        agent: args.agent,
        executionHostId: hostId
      },
      undefined,
      args.target
    )
  }

  const result = await openDesktopStructuredSession(
    {
      kind: 'history',
      structuredSession: {
        sessionId: args.sessionId,
        workspaceId: ''
      },
      agent: args.agent
    },
    { target: args.target, retry: 'open' }
  )
  return result.kind === 'opened'
}

/**
 * Resume a pure CLI AI Vault historical session from Cmd+J using the full target-resolution,
 * window-ownership, twin-host pre-routing, deleted-remote-cwd cleanup, and startup pipeline.
 */
export async function resumeCliSessionFromPalette(session: AiVaultSession): Promise<void> {
  if (!isAiVaultSessionResumableContent(session)) {
    return
  }

  if (session.structuredSession) {
    await restoreStructuredSessionFromPalette({
      sessionId: session.structuredSession.sessionId,
      workspaceId: session.structuredSession.workspaceId,
      agent: session.agent,
      executionHostId: session.executionHostId
    })
    return
  }

  const state = useAppStore.getState()
  const worktreesByRepo = selectWorktreesByRepo(state)
  const folderWorkspaces = selectFolderWorkspaces(state)
  const allWorktrees = [
    ...Object.values(worktreesByRepo).flat(),
    ...folderWorkspaces.map((folder) => getFolderWorkspaceWorktree(folder))
  ].filter((worktree) => !worktree.botOwner && !worktree.orchestrationProvenance)

  const worktreeInfo = resolveAiVaultSessionWorktreeInfo({
    session,
    worktrees: allWorktrees,
    repos: state.repos,
    activeWorktreeId: state.activeWorktreeId
  })

  const targetState = {
    folderWorkspaces,
    projectGroups: state.projectGroups,
    repos: state.repos,
    worktreesByRepo,
    activeRepoId: state.activeRepoId,
    activeWorktreeId: state.activeWorktreeId,
    projects: state.projects,
    settings: state.settings
  }

  let fallbackActiveWorktreeId = state.activeWorktreeId
  const activeWorktree = fallbackActiveWorktreeId
    ? allWorktrees.find((worktree) => worktree.id === fallbackActiveWorktreeId)
    : undefined
  if (
    !activeWorktree ||
    (activeWorktree.hostId ?? LOCAL_EXECUTION_HOST_ID) !== session.executionHostId
  ) {
    const sameHostFallback = allWorktrees.find(
      (worktree) =>
        !worktree.isArchived &&
        (worktree.hostId ?? LOCAL_EXECUTION_HOST_ID) === session.executionHostId
    )
    fallbackActiveWorktreeId = sameHostFallback?.id ?? state.activeWorktreeId
  }

  const resumeState = resolveAiVaultHistorySessionResumeState({
    session,
    worktreeInfo,
    worktrees: allWorktrees,
    repos: state.repos,
    activeWorktreeId: fallbackActiveWorktreeId,
    targetState
  })

  const target = resolveAiVaultSessionLaunchTargetOrNotify({
    sessionFilePath: session.filePath,
    sessionExecutionHostId: session.executionHostId,
    activeWorktreeId: fallbackActiveWorktreeId,
    targetWorktreeId: resumeState.worktreeId ?? undefined,
    targetState
  })
  if (!target) {
    return
  }

  if (!isWorkspaceOwnedByThisWindow(target.worktreeId, session.executionHostId)) {
    routeWorkspaceSelectionToOwner(target.worktreeId, session.executionHostId)
    toast.info(
      translate(
        'auto.components.WorktreeJumpPalette.resumeInOwnerWindow',
        'Switched to the window owning this workspace. Resume the session from there.'
      )
    )
    return
  }

  const resumeKey = JSON.stringify([
    session.executionHostId,
    session.agent,
    session.id,
    target.worktreeId
  ])
  if (pendingCliResumes.has(resumeKey)) {
    return
  }
  pendingCliResumes.add(resumeKey)

  try {
    const prepared = await prepareAiVaultSessionForTerminalResume(session).then(
      dropDeletedRemoteResumeCwd
    )
    const latestState = useAppStore.getState()
    const startup = buildAiVaultResumeStartupForWorktree({
      state: latestState,
      worktreeId: target.worktreeId,
      session: prepared,
      commandOverride: latestState.settings?.agentCmdOverrides?.[session.agent]
    })

    if (resumeHostForWorktree(target.worktreeId) !== session.executionHostId) {
      const activated = activateAndRevealWorkspace(target.worktreeId, {
        executionHostId: session.executionHostId,
        providesInitialSurface: true
      })
      if (!activated) {
        return
      }
    }

    await launchAiVaultSessionAndReveal(
      {
        agent: session.agent,
        worktreeId: target.worktreeId,
        aiVaultTitle: { title: session.title, kind: session.titleKind },
        ...startup
      },
      (message) => describeAiVaultResumeFailure(new Error(message), session.agent)
    )
  } catch (error) {
    notifyAiVaultSessionPreparationFailure(error, session.agent, (message) =>
      describeAiVaultResumeFailure(new Error(message), session.agent)
    )
  } finally {
    pendingCliResumes.delete(resumeKey)
  }
}
