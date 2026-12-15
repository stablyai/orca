import { toast } from 'sonner'
import { useCallback, useMemo, useState } from 'react'
import {
  buildCheckRunDetailsFixBasePrompt,
  getCheckRunDetailsFixDisabledReason,
  isCheckRunDetailsFixCandidate,
  resolveCheckRunDetailsFixCheck,
  resolveHostedReviewForCheckRunDetailsFix,
  resolveCheckRunDetailsFixRepo
} from './check-run-details-fix-context'
import { openSourceControlAiSettingsTarget } from '@/components/right-sidebar/source-control/panel/source-control-ai-settings-navigation'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { readSourceControlLaunchRecipeAgentId } from '../../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import { resolveRepoWorktreeLaunchPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { resolveSourceControlActionRecipe } from '../../../../../../shared/source-control/ai/source-control-ai-operation-policy'
import {
  saveSourceControlActionRecipe,
  type SourceControlAiWriteTarget
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-recipe-save'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '../../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

export async function startCheckRunDetailsFixWithAI(args: {
  worktreeId: string
  check: PRCheckDetail
  details: PRCheckRunDetails | null
}): Promise<boolean> {
  const disabledReason = getCheckRunDetailsFixDisabledReason(args.worktreeId)
  if (disabledReason) {
    toast.message(disabledReason)
    return false
  }
  const resolvedCheck = resolveCheckRunDetailsFixCheck(args.check, args.details)
  if (!isCheckRunDetailsFixCandidate(resolvedCheck)) {
    toast.message(
      translate(
        'auto.components.editor.check.run.details.fix.with.ai.9b2f6d4a81',
        'This check is not failing.'
      )
    )
    return false
  }
  const review = resolveHostedReviewForCheckRunDetailsFix(args.worktreeId)
  if (!review) {
    toast.message(
      translate(
        'auto.components.editor.check.run.details.fix.with.ai.7c3e1b5d42',
        'Open a PR or MR before launching an AI fix.'
      )
    )
    return false
  }
  const repoId = resolveCheckRunDetailsFixRepo(args.worktreeId)?.id
  if (!repoId) {
    return false
  }
  const basePrompt =
    buildCheckRunDetailsFixBasePrompt({
      worktreeId: args.worktreeId,
      check: args.check,
      details: args.details
    }) ?? ''
  if (!basePrompt) {
    return false
  }
  const started = await startFixChecksAgent({
    repoId,
    basePrompt,
    worktreeId: args.worktreeId,
    groupId: args.worktreeId,
    launchSource: 'task_page'
  })
  if (started) {
    toast.success(
      translate(
        'auto.components.editor.check.run.details.fix.with.ai.2ef90c9819',
        'Started an AI agent for this check.'
      )
    )
  }
  return started
}

export function useCheckRunDetailsFixWithAI(args: {
  worktreeId: string | null
  check: PRCheckDetail
  details: PRCheckRunDetails | null
}): {
  canFixWithAI: boolean
  disabledReason: string | undefined
  isFixing: boolean
  fixPrompt: string | null
  repoId: string | null
  connectionId: string | null | undefined
  launchPlatform: NodeJS.Platform | undefined
  savedAgentId: ReturnType<typeof readSourceControlLaunchRecipeAgentId>
  savedCommandInputTemplate: string | null
  savedAgentArgs: string | null
  saveLaunchActionDefault: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => Promise<void>
  openSourceControlAiSettings: () => void
  fixWithAI: () => Promise<boolean>
} {
  const t = useTranslate()
  const [isFixing, setIsFixing] = useState(false)
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const updateRepo = appStoreActions.updateRepo
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  const repo = useMemo(() => resolveCheckRunDetailsFixRepo(args.worktreeId), [args.worktreeId])
  const worktree = useMemo(() => {
    if (!args.worktreeId) {
      return null
    }
    return findFirstIndexedWorktree(selectWorktreesByRepo(useAppStore.getState()), args.worktreeId)
  }, [args.worktreeId])
  const canFixWithAI = isCheckRunDetailsFixCandidate(args.check, args.details)
  const disabledReason = getCheckRunDetailsFixDisabledReason(args.worktreeId, t)
  const fixPrompt = useMemo(() => {
    if (!args.worktreeId || !canFixWithAI) {
      return null
    }
    return buildCheckRunDetailsFixBasePrompt({
      worktreeId: args.worktreeId,
      check: args.check,
      details: args.details
    })
  }, [args.check, args.details, args.worktreeId, canFixWithAI])
  const connectionId = args.worktreeId
    ? (getConnectionId(args.worktreeId) ?? repo?.connectionId ?? null)
    : null
  // Quote for the workspace execution host’s OS, where the fix agent runs.
  const launchPlatform =
    args.worktreeId && repo
      ? resolveRepoWorktreeLaunchPlatform(
          useAppStore.getState(),
          readRuntimeStatuses(),
          repo,
          worktree ?? { id: args.worktreeId }
        )
      : undefined
  const fixChecksRecipe = useMemo(
    () =>
      resolveSourceControlActionRecipe({
        settings,
        repo,
        actionId: 'fixChecks'
      }),
    [repo, settings]
  )
  const saveLaunchActionDefault = useCallback(
    async (
      target: SourceControlAiWriteTarget,
      actionId: SourceControlLaunchActionId,
      recipe: SourceControlActionRecipe
    ): Promise<void> => {
      const state = useAppStore.getState()
      const latestSettings = state.settings
      if (!latestSettings) {
        throw new Error('Settings are not loaded.')
      }
      const latestRepo =
        target.type === 'repo'
          ? (state.repos.find((candidate) => candidate.id === target.repoId) ?? null)
          : null
      const result = saveSourceControlActionRecipe({
        target,
        settings: latestSettings,
        repo: latestRepo,
        actionId,
        recipe
      })
      if ('sourceControlAi' in result) {
        await updateSettings({ sourceControlAi: result.sourceControlAi })
        return
      }
      await updateRepo(result.target.repoId, result.update)
    },
    [updateRepo, updateSettings]
  )
  const openSourceControlAiSettings = useCallback((): void => {
    openSourceControlAiSettingsTarget({
      activeRepo: repo,
      openSettingsTarget,
      openSettingsPage
    })
  }, [openSettingsPage, openSettingsTarget, repo])

  const fixWithAI = useCallback(async (): Promise<boolean> => {
    if (!args.worktreeId || isFixing || disabledReason) {
      return false
    }
    setIsFixing(true)
    try {
      return await startCheckRunDetailsFixWithAI({
        worktreeId: args.worktreeId,
        check: args.check,
        details: args.details
      })
    } finally {
      setIsFixing(false)
    }
  }, [args.check, args.details, args.worktreeId, disabledReason, isFixing])

  return {
    canFixWithAI,
    disabledReason,
    isFixing,
    fixPrompt,
    repoId: repo?.id ?? null,
    connectionId,
    launchPlatform,
    savedAgentId: readSourceControlLaunchRecipeAgentId(fixChecksRecipe),
    savedCommandInputTemplate: fixChecksRecipe.commandInputTemplate ?? null,
    savedAgentArgs: fixChecksRecipe.agentArgs ?? null,
    saveLaunchActionDefault,
    openSourceControlAiSettings,
    fixWithAI
  }
}
