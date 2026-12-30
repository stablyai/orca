import type { TaskPageGroups } from './task-page-groups'
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import type { TaskProvider } from '../../../../shared/work-items/task-providers'
import type {
  TaskSourceAvailabilityNotice,
  TaskSourceHostAvailability
} from './source-selection/task-source-context-summary'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getTaskSourceHostAvailabilityForHost } from './task-page-source-context'
import { getTaskPageRepoSourceContext } from '../../lib/work-items/task-repo-source-context'
import { getRepoBackedProviderAvailability } from '@/components/task-page/source-selection/task-source-provider-availability'
import { getTaskSourceAvailabilityNotice } from './source-selection/task-source-context-summary'
import { getRepoBackedTaskEmptyState } from './task-page-empty-state'
type AvailabilityNoticeArgs = Parameters<typeof getTaskSourceAvailabilityNotice>[0]

export function useTaskPageSourceSummary(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'repoScope'
    | 'listOptions'
    | 'sourceState'
    | 'taskHosts'
    | 'sourceHosts'
  >
) {
  const t = useTranslate()
  const { languageRevision } = groups.taskPage
  const {
    preflightStatus,
    preflightStatusChecked,
    preflightStatusCurrent,
    preflightDescribesDesktop
  } = groups.providerStatus
  const { selectedRepos } = groups.repoScope
  const { sourceOptions } = groups.listOptions
  const { taskSource } = groups.sourceState
  const {
    runtimePreflightStatusByHostId,
    taskSourceRepoContexts,
    hostRegistryById,
    hostLabelById
  } = groups.taskHosts
  const {
    taskSourceHostAvailability,
    accountBackedTaskSourceHostId,
    matterTaskSourceHostId,
    accountBackedTaskSourceHostAvailability
  } = groups.sourceHosts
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
    const availabilityForAccountHost = (hostId: ExecutionHostId): TaskSourceHostAvailability[] => {
      const availability = getTaskSourceHostAvailabilityForHost(
        hostRegistryById.get(hostId),
        hostId
      )
      return availability ? [availability] : []
    }
    const accountAvailability = availabilityForAccountHost(accountBackedTaskSourceHostId)
    const matterAvailability = availabilityForAccountHost(matterTaskSourceHostId)
    const labelFor = (provider: TaskProvider): string =>
      sourceOptions.find((source) => source.id === provider)?.label ?? provider
    const noticeFor = (args: AvailabilityNoticeArgs): TaskSourceAvailabilityNotice | undefined =>
      recomputeOn([languageRevision], () => getTaskSourceAvailabilityNotice(args)) ?? undefined
    return {
      github: noticeFor({
        providerLabel: labelFor('github'),
        sourceCount: selectedRepos.length,
        hostLabelById,
        hostAvailability: availabilityForContexts(
          'github',
          selectedRepos
            .map((repo) => getTaskPageRepoSourceContext(repo, 'github'))
            .filter((context): context is TaskSourceContext => context !== null)
        )
      }),
      gitlab: noticeFor({
        providerLabel: labelFor('gitlab'),
        sourceCount: selectedRepos.length,
        hostLabelById,
        hostAvailability: availabilityForContexts(
          'gitlab',
          selectedRepos
            .map((repo) => getTaskPageRepoSourceContext(repo, 'gitlab'))
            .filter((context): context is TaskSourceContext => context !== null)
        )
      }),
      linear: noticeFor({
        providerLabel: labelFor('linear'),
        sourceCount: 1,
        hostLabelById,
        hostAvailability: accountAvailability
      }),
      jira: noticeFor({
        providerLabel: labelFor('jira'),
        sourceCount: 1,
        hostLabelById,
        hostAvailability: accountAvailability
      }),
      matter: noticeFor({
        providerLabel: labelFor('matter'),
        sourceCount: 1,
        hostLabelById,
        hostAvailability: matterAvailability
      })
    }
  }, [
    accountBackedTaskSourceHostId,
    matterTaskSourceHostId,
    hostRegistryById,
    hostLabelById,
    languageRevision,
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
    const matterHostAvailability = (() => {
      const availability = getTaskSourceHostAvailabilityForHost(
        hostRegistryById.get(matterTaskSourceHostId),
        matterTaskSourceHostId
      )
      return availability ? [availability] : []
    })()
    return recomputeOn([languageRevision], () =>
      getTaskSourceAvailabilityNotice({
        providerLabel,
        sourceCount:
          taskSource === 'linear' || taskSource === 'jira' || taskSource === 'matter'
            ? 1
            : Math.max(1, taskSourceRepoContexts.length),
        hostAvailability:
          taskSource === 'matter'
            ? matterHostAvailability
            : taskSource === 'linear' || taskSource === 'jira'
              ? accountBackedTaskSourceHostAvailability
              : taskSourceHostAvailability,
        hostLabelById
      })
    )
  }, [
    accountBackedTaskSourceHostAvailability,
    hostLabelById,
    hostRegistryById,
    languageRevision,
    matterTaskSourceHostId,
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
          selectedRepoCount: selectedRepos.length
        },
        t
      ),
    [selectedRepos.length, t]
  )
  return { taskSourceAvailabilityNoticeByProvider, taskSourceAvailabilityNotice, githubEmptyState }
}
