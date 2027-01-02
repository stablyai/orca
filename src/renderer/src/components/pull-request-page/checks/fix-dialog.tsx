import React, { useMemo } from 'react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { resolveRepoExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import {
  captureSourceControlActionSelection,
  resolveSourceControlActionRecipe
} from '#shared/source-control/ai/source-control-ai-operation-policy'
import { SourceControlAgentActionDialog } from '@/components/right-sidebar/source-control/ai/SourceControlAgentActionDialog'
import { readSourceControlLaunchRecipeAgentId } from '#shared/source-control/ai/source-control-launch-agent-selection'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { saveFixChecksActionDefault, startFixChecksFromDialog } from './fix-launch'
import { appStoreActions } from '@/store/actions'
import { useGitHubWorkItemTarget } from '@/lib/work-items/github/github-work-item-target-context'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'

export function ChecksFixDialog({
  fixChecksComposerPrompt,
  setFixChecksComposerPrompt,
  targetRepoId,
  item
}: {
  fixChecksComposerPrompt: string
  setFixChecksComposerPrompt: (value: string | null) => void
  targetRepoId: string | null
  item: GitHubWorkItem
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettingsOrThrow
  const updateRepo = appStoreActions.updateRepo
  const repos = useAppStoreKey('repos')
  const projects = useAppStoreKey('projects')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshStateByEnvironment = useAppStoreKey('sshStateByEnvironment')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const ownerHostId = useGitHubWorkItemTarget()?.sourceContext?.hostId ?? null
  const repo = useMemo(() => {
    if (!targetRepoId) {
      return null
    }
    const matches = repos.filter((candidate) =>
      ownerHostId
        ? repoMatchesHostIdentity(candidate, targetRepoId, ownerHostId)
        : candidate.id === targetRepoId
    )
    return matches.length === 1 ? matches[0] : null
  }, [ownerHostId, repos, targetRepoId])
  const fixChecksRecipe = useMemo(
    () => resolveSourceControlActionRecipe({ settings, repo, actionId: 'fixChecks' }),
    [repo, settings]
  )
  const initialFixChecksSelection = useMemo(
    () => captureSourceControlActionSelection({ settings, repo, actionId: 'fixChecks' }),
    [repo, settings]
  )
  // Why: the fix agent runs on the repo's execution host, so its OS decides quoting (#27971).
  const fixChecksLaunchPlatform = useMemo(() => {
    if (!repo) {
      return undefined
    }
    const fact = resolveRepoExecutionHostPlatform(
      { sshConnectionStates, sshStateByEnvironment },
      runtimeStatusByEnvironmentId,
      repo,
      () =>
        getLocalRepoProjectExecutionRuntimeContext(
          {
            activeRepoId: null,
            activeWorktreeId: null,
            projects,
            repos,
            settings,
            worktreesByRepo: {}
          },
          repo.id,
          CLIENT_PLATFORM
        )
    )
    return fact.kind === 'known' ? fact.platform : undefined
  }, [
    projects,
    repo,
    repos,
    runtimeStatusByEnvironmentId,
    settings,
    sshConnectionStates,
    sshStateByEnvironment
  ])

  return (
    <SourceControlAgentActionDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          setFixChecksComposerPrompt(null)
        }
      }}
      actionId="fixChecks"
      title={t('auto.components.PullRequestPage.a053bdd082', 'Fix Broken Checks With AI')}
      description={t(
        'auto.components.PullRequestPage.ddfd42f460',
        'Review the prompt before starting an agent.'
      )}
      baseCommandInput={fixChecksComposerPrompt}
      initialSelection={initialFixChecksSelection}
      connectionId={repo?.connectionId ?? null}
      repoId={targetRepoId}
      promptDelivery="submit-after-ready"
      launchPlatform={fixChecksLaunchPlatform}
      launchSource="task_page"
      savedAgentId={readSourceControlLaunchRecipeAgentId(fixChecksRecipe)}
      savedCommandInputTemplate={fixChecksRecipe.commandInputTemplate ?? null}
      savedAgentArgs={fixChecksRecipe.agentArgs ?? null}
      onSaveAgentDefault={(target, actionId, recipe) =>
        saveFixChecksActionDefault(
          target,
          actionId,
          recipe,
          updateSettings,
          updateRepo,
          ownerHostId ?? undefined
        )
      }
      onLaunched={() => {
        toast.success(
          t(
            'auto.components.PullRequestPage.85e62c5266',
            'Started an AI agent for the broken checks.'
          )
        )
      }}
      onStart={(launch) =>
        startFixChecksFromDialog({
          targetRepoId,
          item,
          ...launch,
          ownerHostId: ownerHostId ?? undefined
        })
      }
    />
  )
}
