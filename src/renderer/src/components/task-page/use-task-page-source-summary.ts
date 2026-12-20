import type { TaskPageSourceAvailabilityPreludeModel } from './use-task-page-source-availability'
import { useMemo } from 'react'
import type { TaskProvider } from '../../../../shared/work-items/task-providers'
import type {
  TaskSourceAvailabilityNotice,
  TaskSourceHostAvailability
} from './source-selection/task-source-context-summary'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { getTaskSourceHostAvailabilityForHost } from './task-page-source-context'
import { getTaskPageRepoSourceContext } from '../../lib/work-items/task-repo-source-context'
import { getRepoBackedProviderAvailability } from '@/components/task-page/source-selection/task-source-provider-availability'
import { getTaskSourceAvailabilityNotice } from './source-selection/task-source-context-summary'
import { getRepoBackedTaskEmptyState } from './task-page-empty-state'
import { useTranslate } from '@/i18n/use-translate'
export function useTaskPageSourceSummary(model: TaskPageSourceAvailabilityPreludeModel) {
  const t = useTranslate()
  const {
    preflightStatus,
    preflightStatusChecked,
    preflightStatusCurrent,
    preflightDescribesDesktop,
    eligibleRepos,
    ineligibleFolderGroups,
    selectedRepos,
    sourceOptions,
    taskSource,
    runtimePreflightStatusByHostId,
    taskSourceRepoContexts,
    hostRegistryById,
    hostLabelById,
    taskSourceHostAvailability,
    accountBackedTaskSourceHostId,
    accountBackedTaskSourceHostAvailability
  } = model
  const taskSourceAvailabilityNoticeByProvider = useMemo<
    Partial<Record<TaskProvider, TaskSourceAvailabilityNotice>>
  >(() => {
    const availabilityForContexts = (
      provider: Extract<TaskProvider, 'github' | 'gitlab'>,
      contexts: readonly TaskSourceContext[]
    ): TaskSourceHostAvailability[] => [
      ...contexts.flatMap((context) => {
        const host = hostRegistryById.get(context.hostId)
        const availability = getTaskSourceHostAvailabilityForHost(host, context.hostId)
        return availability ? [availability] : []
      }),
      ...getRepoBackedProviderAvailability({
        provider,
        contexts,
        preflightStatus,
        preflightReady:
          preflightStatusCurrent && preflightStatusChecked && preflightDescribesDesktop,
        runtimePreflightStatusByHostId
      })
    ]
    const accountHost = hostRegistryById.get(accountBackedTaskSourceHostId)
    const accountHostAvailability = getTaskSourceHostAvailabilityForHost(
      accountHost,
      accountBackedTaskSourceHostId
    )
    const accountAvailability = accountHostAvailability ? [accountHostAvailability] : []
    const labelFor = (provider: TaskProvider): string =>
      sourceOptions.find((source) => source.id === provider)?.label ?? provider
    return {
      github:
        getTaskSourceAvailabilityNotice({
          providerLabel: labelFor('github'),
          sourceCount: selectedRepos.length,
          hostLabelById,
          hostAvailability: availabilityForContexts(
            'github',
            selectedRepos
              .map((repo) => getTaskPageRepoSourceContext(repo, 'github'))
              .filter((context): context is TaskSourceContext => context !== null)
          )
        }) ?? undefined,
      gitlab:
        getTaskSourceAvailabilityNotice({
          providerLabel: labelFor('gitlab'),
          sourceCount: selectedRepos.length,
          hostLabelById,
          hostAvailability: availabilityForContexts(
            'gitlab',
            selectedRepos
              .map((repo) => getTaskPageRepoSourceContext(repo, 'gitlab'))
              .filter((context): context is TaskSourceContext => context !== null)
          )
        }) ?? undefined,
      linear:
        getTaskSourceAvailabilityNotice({
          providerLabel: labelFor('linear'),
          sourceCount: 1,
          hostLabelById,
          hostAvailability: accountAvailability
        }) ?? undefined,
      jira:
        getTaskSourceAvailabilityNotice({
          providerLabel: labelFor('jira'),
          sourceCount: 1,
          hostLabelById,
          hostAvailability: accountAvailability
        }) ?? undefined
    }
  }, [
    accountBackedTaskSourceHostId,
    hostRegistryById,
    hostLabelById,
    preflightStatus,
    preflightStatusChecked,
    preflightStatusCurrent,
    preflightDescribesDesktop,
    runtimePreflightStatusByHostId,
    selectedRepos,
    sourceOptions
  ])
  const taskSourceAvailabilityNotice = useMemo(() => {
    const providerLabel =
      sourceOptions.find((source) => source.id === taskSource)?.label ?? taskSource
    return getTaskSourceAvailabilityNotice({
      providerLabel,
      sourceCount:
        taskSource === 'linear' || taskSource === 'jira'
          ? 1
          : Math.max(1, taskSourceRepoContexts.length),
      hostAvailability:
        taskSource === 'linear' || taskSource === 'jira'
          ? accountBackedTaskSourceHostAvailability
          : taskSourceHostAvailability,
      hostLabelById
    })
  }, [
    accountBackedTaskSourceHostAvailability,
    hostLabelById,
    sourceOptions,
    taskSource,
    taskSourceHostAvailability,
    taskSourceRepoContexts.length
  ])
  const githubEmptyState = useMemo(
    () =>
      getRepoBackedTaskEmptyState(
        {
          provider: 'github',
          selectedRepoCount: selectedRepos.length,
          folderOnlyProjectCount: eligibleRepos.length === 0 ? ineligibleFolderGroups.length : 0
        },
        t
      ),
    [eligibleRepos.length, ineligibleFolderGroups.length, selectedRepos.length, t]
  )
  const nextModel = model as typeof model & {
    taskSourceAvailabilityNoticeByProvider: typeof taskSourceAvailabilityNoticeByProvider
    taskSourceAvailabilityNotice: typeof taskSourceAvailabilityNotice
    githubEmptyState: typeof githubEmptyState
  }
  nextModel.taskSourceAvailabilityNoticeByProvider = taskSourceAvailabilityNoticeByProvider
  nextModel.taskSourceAvailabilityNotice = taskSourceAvailabilityNotice
  nextModel.githubEmptyState = githubEmptyState
  return nextModel
}
export type TaskPageSourceSummaryModel = ReturnType<typeof useTaskPageSourceSummary>
