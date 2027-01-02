import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RewindCheckpointsProjectOverride } from '#shared/native-chat/settings/native-chat-rewind-checkpoints'
import {
  getHostSettingUnsupportedNote,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

const noopUpdate = (): void => {}

export function getRepositoryRewindCheckpointsSearchEntry(
  t: Translate = translate
): SettingsSearchEntry {
  return {
    title: t(
      'components.RepositoryRewindCheckpointsSection.title',
      'Pre-turn Git rewind checkpoints'
    ),
    description: t(
      'components.RepositoryRewindCheckpointsSection.description',
      'Override whether Orca saves a Git snapshot before each chat turn in this project. Conversation rewind still works when off.'
    ),
    keywords: searchKeywords(
      [
        ['components.RepositoryRewindCheckpointsSection.keywordRewind', 'rewind'],
        ['components.RepositoryRewindCheckpointsSection.keywordCheckpoint', 'checkpoint'],
        ['components.RepositoryRewindCheckpointsSection.keywordSnapshot', 'snapshot'],
        ['components.RepositoryRewindCheckpointsSection.keywordGit', 'git']
      ],
      t
    )
  }
}

export function RepositoryRewindCheckpointsSection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  updateRepo: (
    repoId: string,
    updates: { rewindCheckpoints: RewindCheckpointsProjectOverride | null }
  ) => void | Promise<boolean>
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [saveFailed, setSaveFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const settings = useAppStoreKey('settings')
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  const owner: RuntimeClientTarget =
    host?.kind === 'runtime'
      ? { kind: 'environment', environmentId: host.environmentId }
      : { kind: 'local' }
  const hostLabel = useSettingsHostLabel(owner)
  const { setting: globalSetting } = useHostSetting({
    owner,
    settingKey: 'nativeChatRewindCheckpoints',
    localSettings: settings ?? {},
    updateLocalSettings: noopUpdate,
    updateFailedMessage: ''
  })
  const entry = getRepositoryRewindCheckpointsSearchEntry(t)
  const value: RewindCheckpointsProjectOverride = repo.rewindCheckpoints ?? 'inherit'
  const unsupportedHost = owner.kind === 'environment' && globalSetting.state === 'unsupported'
  const defaultLabel =
    globalSetting.state === 'ready'
      ? globalSetting.value
        ? t('components.RepositoryRewindCheckpointsSection.optionDefaultOn', 'Default (On)')
        : t('components.RepositoryRewindCheckpointsSection.optionDefaultOff', 'Default (Off)')
      : t('components.RepositoryRewindCheckpointsSection.optionDefault', 'Default')

  const saveOverride = async (next: RewindCheckpointsProjectOverride): Promise<void> => {
    setSaveFailed(false)
    setSaving(true)
    try {
      const saved = await Promise.resolve(
        updateRepo(repo.id, { rewindCheckpoints: next === 'inherit' ? null : next })
      ).catch(() => false)
      setSaveFailed(saved === false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={[repo.displayName, ...(entry.keywords ?? [])]}
      className="space-y-3 py-3"
      forceVisible={forceVisible}
    >
      <div className="space-y-1">
        <div className="text-sm font-semibold">{entry.title}</div>
        <p className="text-xs text-muted-foreground">
          {unsupportedHost ? getHostSettingUnsupportedNote(hostLabel, t) : entry.description}
        </p>
      </div>
      <SettingsSegmentedControl<RewindCheckpointsProjectOverride>
        value={value}
        onChange={(next) => {
          if (next !== value) {
            void saveOverride(next)
          }
        }}
        ariaLabel={entry.title}
        size="sm"
        options={[
          { value: 'inherit', label: defaultLabel, disabled: unsupportedHost || saving },
          {
            value: 'enabled',
            label: t('components.RepositoryRewindCheckpointsSection.optionOn', 'On'),
            disabled: unsupportedHost || saving
          },
          {
            value: 'disabled',
            label: t('components.RepositoryRewindCheckpointsSection.optionOff', 'Off'),
            disabled: unsupportedHost || saving
          }
        ]}
      />
      {saveFailed ? (
        <p role="alert" className="text-xs text-destructive">
          {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
