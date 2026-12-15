import { useCallback, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { SourceControlRecoveryNotice } from '../commit/recovery-notice'
import {
  getDefaultSourceControlRecoveryLaunchCopy,
  launchSourceControlRecoveryAgentWithDefault
} from '../ai/recovery-launch'
import type { SourceControlPanelModel } from './use-panel-model'
import {
  projectTaskFolderActionFailure,
  type TaskFolderActionFailure
} from './task-folder-action-failure'
import { useSourceControlScope } from './worktree-scope'

/** The panel's Source Control AI context; the AI Fix launch reuses the single-repo recovery launcher. */
export type TaskFolderRecoveryAi = Pick<
  SourceControlPanelModel,
  | 'activeRepo'
  | 'activeWorktreeId'
  | 'activeGroupId'
  | 'activeConnectionId'
  | 'activeSourceControlLaunchPlatform'
  | 'sourceControlAiActionsVisible'
  | 'getLaunchActionRecipe'
  | 'saveLaunchActionDefault'
  | 'openSourceControlAiSettings'
>

const RECOVERY_TARGETS = {
  commit: { id: 'task-folder-commit-error', actionId: 'fixCommitFailure' },
  push: { id: 'task-folder-push-error', actionId: 'fixPushFailure' }
} as const

/** Inline Commit/Push blocked card for the failures visible on the active repository tab. */
export function TaskFolderRecoveryNotice({
  failure,
  scope: repoScope,
  taskFolderRoot,
  recoveryAi,
  className
}: {
  failure: TaskFolderActionFailure | null
  scope: string
  taskFolderRoot: string
  recoveryAi?: TaskFolderRecoveryAi
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const scope = useSourceControlScope()
  const [isLaunching, setIsLaunching] = useState(false)
  const notice = useMemo(
    () => projectTaskFolderActionFailure(failure, repoScope, taskFolderRoot),
    [failure, repoScope, taskFolderRoot]
  )
  const recoveryKind = notice?.recoveryKind ?? 'commit'
  const recoveryCwd = notice?.recoveryCwd
  const prompt = notice?.prompt ?? null
  const { id, actionId } = RECOVERY_TARGETS[recoveryKind]
  const worktreeId = recoveryAi?.activeWorktreeId ?? null

  const handleFixWithAI = useCallback(
    async (promptOverride?: string): Promise<boolean> => {
      if (isLaunching || !recoveryAi || !worktreeId) {
        return false
      }
      setIsLaunching(true)
      return runWithFinally(
        () =>
          launchSourceControlRecoveryAgentWithDefault({
            activeWorktreeId: worktreeId,
            placementWorkspaceId: scope?.placementWorkspaceId,
            initialCwd: recoveryCwd,
            executionHostId: scope?.executionHostId,
            activeGroupId: recoveryAi.activeGroupId,
            activeSourceControlLaunchPlatform: recoveryAi.activeSourceControlLaunchPlatform,
            sourceRepoConnectionId: recoveryAi.activeRepo?.connectionId,
            actionId,
            basePrompt: prompt,
            promptOverride,
            getLaunchActionRecipe: recoveryAi.getLaunchActionRecipe,
            getStoreState: useAppStore.getState,
            copy: getDefaultSourceControlRecoveryLaunchCopy(recoveryKind)
          }),
        () => setIsLaunching(false)
      )
    },
    [actionId, isLaunching, prompt, recoveryAi, recoveryCwd, recoveryKind, scope, worktreeId]
  )

  if (!notice) {
    return null
  }
  const copy =
    recoveryKind === 'push'
      ? {
          title: t(
            'auto.components.right.sidebar.SourceControl.pushRecovery.011f9713fc',
            'Push blocked'
          ),
          detailsTitle: t(
            'auto.components.right.sidebar.SourceControl.pushRecovery.a9bf7c171a',
            'Push Failed'
          )
        }
      : {
          title: t('auto.components.right.sidebar.SourceControl.011f9713fc', 'Commit blocked'),
          detailsTitle: t('auto.components.right.sidebar.SourceControl.a9bf7c171a', 'Commit Failed')
        }
  const card = (
    <SourceControlRecoveryNotice
      id={id}
      recoveryKind={recoveryKind}
      title={copy.title}
      detailsTitle={copy.detailsTitle}
      summary={notice.summary}
      detailText={notice.detailText}
      hasDetails={notice.hasDetails}
      kindLabel={notice.kindLabel}
      prompt={prompt}
      worktreeId={worktreeId}
      groupId={recoveryAi?.activeGroupId ?? worktreeId}
      connectionId={recoveryAi?.activeConnectionId}
      repoId={recoveryAi?.activeRepo?.id}
      launchPlatform={recoveryAi?.activeSourceControlLaunchPlatform}
      initialCwd={recoveryCwd}
      sourceControlAiActionsVisible={recoveryAi?.sourceControlAiActionsVisible ?? false}
      isLaunching={isLaunching}
      recipe={recoveryAi?.getLaunchActionRecipe(actionId)}
      onSaveLaunchActionDefault={recoveryAi?.saveLaunchActionDefault}
      onOpenSourceControlAiSettings={recoveryAi?.openSourceControlAiSettings}
      onFixWithAI={handleFixWithAI}
    />
  )
  return className ? <div className={className}>{card}</div> : card
}
