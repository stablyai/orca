import { toast } from 'sonner'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { buildPullRequestFixChecksPrompt } from '@/lib/source-control/checks/pull-request-fix-checks-prompt'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '@/i18n/i18n'

export async function fixBrokenGitHubChecks({
  item,
  repoId,
  repoPath,
  prRepo,
  sourceContext,
  fixingChecks,
  failedChecksLength,
  list,
  mountedRef,
  setFixingChecks
}: {
  item: GitHubWorkItem
  repoId: string | null
  repoPath: string | null
  prRepo: GitHubOwnerRepo | null
  sourceContext?: TaskSourceContext | null
  fixingChecks: boolean
  failedChecksLength: number
  list: PRCheckDetail[]
  mountedRef: { current: boolean }
  setFixingChecks: (value: boolean) => void
}): Promise<void> {
  const targetRepoId = repoId ?? item.repoId
  if (!targetRepoId || fixingChecks) {
    return
  }
  if (failedChecksLength === 0) {
    toast.message(
      translate('auto.components.GitHubItemDialog.1690fd7f4a', 'No broken checks to fix.')
    )
    return
  }

  setFixingChecks(true)
  try {
    const basePrompt = await buildPullRequestFixChecksPrompt({
      item,
      checks: list,
      repoId: targetRepoId,
      repoPath,
      prRepo,
      sourceContext
    })
    const started = await startFixChecksAgent({
      item,
      repoId: targetRepoId,
      ...(sourceContext?.hostId ? { workspaceHostId: sourceContext.hostId } : {}),
      basePrompt,
      // Loading the logs takes a moment: an agent never takes the view from someone who left the page.
      isStillOnPage: () => mountedRef.current,
      launchSource: 'task_page',
      telemetrySource: 'sidebar',
      openModalFallback: () => {
        toast.error(
          translate(
            'auto.components.GitHubItemDialog.06482d6190',
            'Unable to create a fix workspace automatically.'
          )
        )
      }
    })
    if (started) {
      toast.success(
        translate(
          'auto.components.GitHubItemDialog.28986b3747',
          'Started an AI agent for the broken checks.'
        )
      )
    }
  } catch (err) {
    const message = errorMessage(err)
    console.error('Failed to start fix checks agent', err)
    toast.error(
      translate(
        'auto.components.GitHubItemDialog.03e542fcfe',
        'Failed to start an AI agent for the broken checks: {{value0}}',
        { value0: message }
      )
    )
  } finally {
    setFixingChecks(false)
  }
}
