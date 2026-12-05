import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { isAiVaultAgent } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isResumableTuiAgent } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getAgentForkArgv } from '../../../../../shared/agent-launch/startup/agent-resume-argv'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  buildAiVaultCliForkStartupForWorktree,
  captureAiVaultCliForkOwner,
  readAiVaultCliForkLaunchSettings
} from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { aiVaultSessionAfterResumePreparation } from '../../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { aiVaultForkSplitTarget } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'
import type { AiVaultTerminalForkPlacement } from '@/lib/agent-session/resume/history/ai-vault-terminal-fork-placement'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import type { AiVaultResumeCommandSession } from '../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { notifyAiVaultSessionPreparationFailure } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import { describeAiVaultCliForkFailure } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-cli-fork'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'

/** A live pane whose CLI can fork its own conversation: `claude --fork-session`, `codex fork`, `grok`, `pi --fork`. */
export function canForkPaneSessionInCli(
  state: Pick<AppState, 'agentStatusByPaneKey' | 'paneForegroundAgentByPaneKey'>,
  paneKey: string
): boolean {
  // A pane that returned to its shell no longer runs the agent its last status row names.
  if (state.paneForegroundAgentByPaneKey[paneKey]?.shellForeground === true) {
    return false
  }
  const row = state.agentStatusByPaneKey.get(paneKey)
  const agent = row?.agentType
  const providerSession = row?.providerSession
  return Boolean(
    agent &&
    providerSession?.id &&
    isAiVaultAgent(agent) &&
    isResumableTuiAgent(agent) &&
    getAgentForkArgv(agent, providerSession)
  )
}

/** `<home>/sessions/YYYY/MM/DD/rollout-*.jsonl` names its Codex home; the fork pins it so the CLI finds the copy source. */
function codexHomeFromRolloutPath(transcriptPath: string | undefined): string | null {
  if (!transcriptPath) {
    return null
  }
  const separator = transcriptPath.includes('\\') ? '\\' : '/'
  const parts = transcriptPath.split(/[\\/]/)
  const sessions = parts.lastIndexOf('sessions')
  if (sessions < 1 || parts.length - sessions !== 5) {
    return null
  }
  return parts.slice(0, sessions).join(separator)
}

/** The tab's group: the fork splits against the pane it came from, not whatever gained focus. */
function sourceGroupId(args: { tabId: string; worktreeId: string }): string | null {
  return (
    useAppStore
      .getState()
      .unifiedTabsByWorktree[args.worktreeId]?.find((tab) => tab.id === args.tabId)?.groupId ?? null
  )
}

/** Fork the pane's own CLI conversation into a copy (new ID) beside it; the source pane is untouched. */
export async function forkPaneSessionInCli(args: {
  paneKey: string
  tabId: string
  worktreeId: string
  placement: AiVaultTerminalForkPlacement
}): Promise<boolean> {
  const state = useAppStore.getState()
  const row = state.agentStatusByPaneKey.get(args.paneKey)
  const agent = row?.agentType
  const providerSession = row?.providerSession
  if (!canForkPaneSessionInCli(state, args.paneKey)) {
    return false
  }
  if (!agent || !providerSession?.id || !isAiVaultAgent(agent) || !isResumableTuiAgent(agent)) {
    return false
  }
  const executionHostId = getExecutionHostIdForWorktree(state, args.worktreeId)
  const session: AiVaultResumeCommandSession = {
    agent,
    sessionId: providerSession.id,
    cwd: providerSession.cwd ?? null,
    codexHome: codexHomeFromRolloutPath(providerSession.transcriptPath),
    executionHostId,
    ...(providerSession.transcriptPath ? { filePath: providerSession.transcriptPath } : {})
  }
  try {
    // A fork only reads the conversation; the host readies its home without taking the source over.
    const prepared = await window.api.aiVault.prepareSessionResume({
      agent,
      sessionId: session.sessionId,
      filePath: session.filePath ?? '',
      codexHome: session.codexHome,
      executionHostId,
      fork: true
    })
    const preparedSession = aiVaultSessionAfterResumePreparation(session, prepared)
    const owner = captureAiVaultCliForkOwner(executionHostId)
    const settings = await readAiVaultCliForkLaunchSettings({
      owner,
      localSettings: useAppStore.getState().settings
    })
    const startup = buildAiVaultCliForkStartupForWorktree({
      state: useAppStore.getState(),
      worktreeId: args.worktreeId,
      session: preparedSession,
      copied: prepared.forkedSession !== undefined,
      owner,
      settings
    })
    if (!startup) {
      toast.error(
        translate(
          'auto.components.tab.bar.nativeChatCliFork.cannotOpenInCli',
          'This session cannot be opened in the CLI.'
        )
      )
      return false
    }
    const split = aiVaultForkSplitTarget(args.worktreeId, args.placement, sourceGroupId(args))
    await launchAiVaultSessionAndReveal(
      {
        agent,
        worktreeId: args.worktreeId,
        ...startup,
        ...(split
          ? { targetGroupId: split.targetGroupId, splitDirection: split.splitDirection }
          : {})
      },
      describeAiVaultCliForkFailure
    )
    return true
  } catch (error) {
    notifyAiVaultSessionPreparationFailure(error, agent, describeAiVaultCliForkFailure)
    return false
  }
}
