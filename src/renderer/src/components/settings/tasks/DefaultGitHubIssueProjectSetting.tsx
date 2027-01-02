import { useMemo } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  getExecutionHostLabel,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeDefaultGitHubIssueRepoId } from '#shared/work-items/default-github-issue-project'
import { RepoMark } from '@/components/repo/RepoMark'
import { useTranslate } from '@/i18n/use-translate'
import {
  buildDefaultGitHubIssueProjectOptions,
  type DefaultGitHubIssueProjectOption
} from '@/lib/work-items/github/github-issue-start-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectGroup,
  type SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  DEFAULT_GITHUB_ISSUE_PROJECT_SETTING_ID,
  getDefaultGitHubIssueProjectSearchEntry
} from './tasks-search'

const ISSUE_OWN_REPO_VALUE = '__issue_own_repo__'

function resolveHostLabel(
  hostId: ExecutionHostId,
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string>,
  sshTargetLabels: ReadonlyMap<string, string>,
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
): string {
  const override = hostLabelOverrides.get(hostId)?.trim()
  if (override) {
    return override
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime') {
    const environmentName = runtimeEnvironments
      .find((entry) => entry.id === parsed.environmentId)
      ?.name.trim()
    if (environmentName) {
      return environmentName
    }
  } else if (parsed?.kind === 'ssh') {
    const sshLabel = sshTargetLabels.get(parsed.targetId)?.trim()
    if (sshLabel) {
      return sshLabel
    }
  }
  return getExecutionHostLabel(hostId)
}

function formatProjectOptionDetail(
  option: DefaultGitHubIssueProjectOption,
  hostLabelOverrides: ReadonlyMap<ExecutionHostId, string>,
  sshTargetLabels: ReadonlyMap<string, string>,
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
): string | undefined {
  if (option.hostId === LOCAL_EXECUTION_HOST_ID) {
    return option.duplicateDisplayName ? option.repo.path : undefined
  }
  const hostLabel = resolveHostLabel(
    option.hostId,
    hostLabelOverrides,
    sshTargetLabels,
    runtimeEnvironments
  )
  return option.duplicateDisplayName ? `${hostLabel} · ${option.repo.path}` : hostLabel
}

export function DefaultGitHubIssueProjectSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')

  const savedRepoId = normalizeDefaultGitHubIssueRepoId(settings.defaultGitHubIssueRepoId)
  const hostLabelOverrides = useMemo(
    () => getHostDisplayLabelOverrides({ hostSettingOverrides: settings.hostSettingOverrides }),
    [settings.hostSettingOverrides]
  )
  const { options, unavailableSavedRepo } = useMemo(
    () => buildDefaultGitHubIssueProjectOptions({ repos, savedRepoId }),
    [repos, savedRepoId]
  )

  const entry = getDefaultGitHubIssueProjectSearchEntry()
  const title = t(
    'settings.tasks.defaultGitHubIssueProject.title',
    'Default project for started tasks'
  )
  const description = t(
    'settings.tasks.defaultGitHubIssueProject.description',
    'Preselect this project when starting a workspace from a GitHub issue. Pull requests always use their own repository.'
  )

  const projectSelectOptions: SettingsSearchableSelectOption[] = options.map((option) => {
    const detail = formatProjectOptionDetail(
      option,
      hostLabelOverrides,
      sshTargetLabels,
      runtimeEnvironments
    )
    return {
      value: option.repo.id,
      label: option.repo.displayName,
      icon: <RepoMark repo={option.repo} />,
      ...(detail ? { detail } : {}),
      keywords: [
        option.repo.displayName,
        option.repo.path,
        option.repo.id,
        ...(detail ? [detail] : [])
      ]
    }
  })

  if (unavailableSavedRepo) {
    const unavailableLabel = unavailableSavedRepo.displayName
      ? t('settings.tasks.defaultGitHubIssueProject.unavailableNamed', '{{name}} (unavailable)', {
          name: unavailableSavedRepo.displayName
        })
      : t('settings.tasks.defaultGitHubIssueProject.unavailable', 'Unavailable project')
    projectSelectOptions.push({
      value: unavailableSavedRepo.id,
      label: unavailableLabel,
      detail: t(
        'settings.tasks.defaultGitHubIssueProject.fallsBackToIssueRepo',
        "Uses the issue's own repository"
      ),
      keywords: [unavailableLabel],
      disabled: true
    })
  }

  const groups: SettingsSearchableSelectGroup[] = [
    {
      key: 'default',
      options: [
        {
          value: ISSUE_OWN_REPO_VALUE,
          label: t(
            'settings.tasks.defaultGitHubIssueProject.issueOwnRepo',
            "The issue's own repository"
          )
        }
      ]
    },
    ...(projectSelectOptions.length > 0
      ? [
          {
            key: 'projects',
            separated: true,
            options: projectSelectOptions
          }
        ]
      : [])
  ]

  const selectedValue = savedRepoId ?? ISSUE_OWN_REPO_VALUE

  return (
    <SearchableSetting
      id={DEFAULT_GITHUB_ISSUE_PROJECT_SETTING_ID}
      title={title}
      description={description}
      keywords={entry.keywords}
    >
      <SettingsRow
        label={title}
        description={description}
        setting="defaultGitHubIssueRepoId"
        control={
          <SettingsSearchableSelect
            ariaLabel={title}
            value={selectedValue}
            groups={groups}
            searchPlaceholder={t(
              'settings.tasks.defaultGitHubIssueProject.searchPlaceholder',
              'Search projects…'
            )}
            onValueChange={(next) => {
              const nextRepoId =
                next === ISSUE_OWN_REPO_VALUE ? null : normalizeDefaultGitHubIssueRepoId(next)
              updateSettings({ defaultGitHubIssueRepoId: nextRepoId })
            }}
          />
        }
      />
    </SearchableSetting>
  )
}
