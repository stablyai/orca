import type React from 'react'
import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GitHubChecksContextOwner } from '@/components/github/github-checks-tab-state'
import {
  getGitHubRuntimeRepoId,
  type GitHubRuntimeHost
} from '@/lib/work-items/github/github-source-runtime-context'
import { startFixChecksAgent } from '@/lib/source-control/checks/fix-checks-agent-launch'
import { buildPullRequestFixChecksPrompt } from '@/lib/source-control/checks/pull-request-fix-checks-prompt'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '#shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import {
  codeHostErrorText,
  isCodeHostUnavailable
} from '@/lib/source-control/remote/code-host-error-copy'

type RuntimeHost = GitHubRuntimeHost | null

export type ChecksTabActionContext = {
  canUseChecksRepoContext: boolean
  runtimeHost: RuntimeHost
  sourceContext?: TaskSourceContext | null
  repoId: string | null
  repoPath: string | null
  item: GitHubWorkItem
  itemNumber: number
  itemRepoId: string
  headSha: string | undefined
  prRepo: GitHubOwnerRepo | null
  mountedRef: { current: boolean }
  committedChecksContextOwnerRef: { current: GitHubChecksContextOwner }
  setRerunningOwner: React.Dispatch<React.SetStateAction<GitHubChecksContextOwner | null>>
  handleRefresh: (expectedContextOwner?: GitHubChecksContextOwner) => Promise<unknown>
}

export async function rerunGitHubChecksTab(
  ctx: ChecksTabActionContext,
  expectedHeadSha: string | undefined,
  failedOnly: boolean,
  rerunning: boolean
): Promise<void> {
  if (!ctx.canUseChecksRepoContext || rerunning) {
    return
  }
  const rerunContextOwner = ctx.committedChecksContextOwnerRef.current
  ctx.setRerunningOwner(rerunContextOwner)
  try {
    const result = ctx.runtimeHost
      ? await callRuntimeRpc(
          { kind: 'environment', environmentId: ctx.runtimeHost.environmentId },
          'github.rerunPRChecks',
          {
            repo: getGitHubRuntimeRepoId(ctx.sourceContext, ctx.repoId ?? ctx.itemRepoId),
            prNumber: ctx.itemNumber,
            headSha: ctx.headSha,
            expectedHeadSha,
            failedOnly,
            prRepo: ctx.prRepo
          },
          { timeoutMs: 30_000 }
        )
      : await window.api.gh.rerunPRChecks({
          repoPath: ctx.repoPath ?? '',
          repoId: ctx.repoId ?? undefined,
          sourceContext: ctx.sourceContext,
          prNumber: ctx.itemNumber,
          headSha: ctx.headSha,
          expectedHeadSha,
          failedOnly,
          prRepo: ctx.prRepo
        })
    if (
      !ctx.mountedRef.current ||
      ctx.committedChecksContextOwnerRef.current !== rerunContextOwner
    ) {
      return
    }
    if (!result.ok) {
      toast.error(codeHostErrorText(result))
      // Other runs may have started; a partial start carries no code.
      if (!isCodeHostUnavailable(result)) {
        await ctx.handleRefresh(rerunContextOwner)
      }
      return
    }
    toast.success(
      result.count === 1
        ? translate('auto.components.GitHubItemDialog.ddafe851e1', 'Check rerun requested')
        : translate('auto.components.GitHubItemDialog.e463ec935f', 'Check reruns requested')
    )
    await ctx.handleRefresh(rerunContextOwner)
  } catch (err) {
    if (
      ctx.mountedRef.current &&
      ctx.committedChecksContextOwnerRef.current === rerunContextOwner
    ) {
      toast.error(
        readIpcErrorDetail(err) ??
          translate('auto.components.GitHubItemDialog.9e7c221b8d', 'Failed to rerun checks')
      )
    }
  } finally {
    if (ctx.mountedRef.current) {
      ctx.setRerunningOwner((current) => (current === rerunContextOwner ? null : current))
    }
  }
}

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
