import { GitBranch } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import { buildAiVaultResumeStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { prepareAiVaultSessionForTerminalResume } from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import { launchAiVaultSessionAndReveal } from '@/lib/agent-session/resume/history/launch-ai-vault-session-and-reveal'
import { describeAiVaultResumeFailure } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import {
  isAiVaultSessionResumableContent,
  type AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  buildAiVaultOriginalPaneIndex,
  findOriginalAiVaultSessionPaneInIndex
} from '../session-actions/ai-vault-original-pane-index'
import {
  notifyAiVaultSessionPreparationFailure,
  resolveAiVaultSessionLaunchTargetOrNotify
} from '../session-actions/ai-vault-session-launch-feedback'

export type AiVaultOtherWorktreeResume = {
  session: AiVaultSession
  sourceWorktreeId: string
}

function destinations(state: AppState, { session, sourceWorktreeId }: AiVaultOtherWorktreeResume) {
  const origin = state.getKnownWorktreeById(sourceWorktreeId)
  if (
    !origin ||
    state.repos.find((repo) => repo.id === origin.repoId)?.kind === 'folder' ||
    session.executionHostId !== 'local' ||
    getKnownExecutionHostIdForWorktree(state, origin.id) !== 'local' ||
    (session.agent !== 'claude' && session.agent !== 'codex') ||
    session.structuredSession ||
    session.subagent ||
    !isAiVaultSessionResumableContent(session)
  ) {
    return []
  }

  return (selectWorktreesByRepo(state)[origin.repoId] ?? []).filter(
    (worktree) =>
      !worktree.isArchived &&
      worktree.id !== origin.id &&
      worktree.path !== origin.path &&
      getKnownExecutionHostIdForWorktree(state, worktree.id) === 'local'
  )
}

const pendingResumes = new Set<string>()

async function resumeInWorktree(resume: AiVaultOtherWorktreeResume, worktreeId: string) {
  const { session } = resume
  if (pendingResumes.has(session.id)) {
    return
  }
  pendingResumes.add(session.id)
  try {
    const prepared = await prepareAiVaultSessionForTerminalResume(session)
    const state = useAppStore.getState()
    const target = destinations(state, resume).find((worktree) => worktree.id === worktreeId)
    if (
      !target ||
      findOriginalAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(state), session)
    ) {
      toast.error(
        translate(
          'aiVault.resumeOtherWorktreeUnavailable',
          'Close the original agent session and make sure the destination worktree is available.'
        )
      )
      return
    }

    if (
      !resolveAiVaultSessionLaunchTargetOrNotify({
        sessionFilePath: session.filePath,
        sessionExecutionHostId: session.executionHostId,
        activeWorktreeId: state.activeWorktreeId,
        targetWorktreeId: worktreeId,
        targetState: state
      })
    ) {
      return
    }

    // Preserve the recorded provider identity, but start the terminal in the selected checkout.
    const startup = buildAiVaultResumeStartupForWorktree({
      state,
      worktreeId,
      session: { ...prepared, cwd: target.path, resumeCommand: '' }
    })
    await launchAiVaultSessionAndReveal(
      { agent: session.agent, worktreeId, ...startup },
      (message) => describeAiVaultResumeFailure(new Error(message), session.agent)
    )
  } catch (error) {
    notifyAiVaultSessionPreparationFailure(error, session.agent)
  } finally {
    pendingResumes.delete(session.id)
  }
}

function listResumeDestinations(resume: AiVaultOtherWorktreeResume) {
  return destinations(useAppStore.getState(), resume)
}

export function AiVaultResumeOtherWorktreeMenu({
  resume,
  menuKind
}: {
  resume: AiVaultOtherWorktreeResume
  menuKind: 'context' | 'dropdown'
}): React.JSX.Element | null {
  const t = useTranslate()
  const worktrees = listResumeDestinations(resume)
  if (!worktrees.length) {
    return null
  }
  const Sub = menuKind === 'context' ? ContextMenuSub : DropdownMenuSub
  const Trigger = menuKind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const Content = menuKind === 'context' ? ContextMenuSubContent : DropdownMenuSubContent
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <Sub>
      <Trigger>
        <GitBranch className="size-3.5" />
        {t('aiVault.resumeOtherWorktree', 'Resume in Another Worktree')}
      </Trigger>
      <Content className="scrollbar-sleek max-h-72 overflow-y-auto">
        {worktrees.map((worktree) => (
          <Item key={worktree.id} onSelect={() => void resumeInWorktree(resume, worktree.id)}>
            {worktree.displayName}
          </Item>
        ))}
      </Content>
    </Sub>
  )
}
