import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'

export function getRepositoryChatReferencesEntry(t: Translate = translate) {
  return {
    title: t(
      'components.settings.nativeChat.projectPlainNumbersTitle',
      'Keep #123 as plain text in this project'
    ),
    description: t(
      'components.settings.nativeChat.projectPlainNumbersCopy',
      'Skip automatic GitHub links for numbers in chat. Links like owner/repo#123 and full URLs still work.'
    )
  }
}

// Project switches share one list. Each change reads the result of the preceding write.
let exclusionsWrite = Promise.resolve()

export function RepositoryChatReferences({
  repo,
  forceVisible
}: {
  repo: Repo
  forceVisible: boolean
}): React.JSX.Element {
  const entry = getRepositoryChatReferencesEntry(useTranslate())
  const key = getRepoHostIdentity(repo)
  const excluded = useAppStoreKey(
    'settings',
    (s) => s?.nativeChatBareReferenceExclusions?.includes(key) === true
  )
  const change = (checked: boolean): void => {
    const save = (): Promise<void> => {
      const keys = new Set(useAppStore.getState().settings?.nativeChatBareReferenceExclusions)
      if (checked) {
        keys.add(key)
      } else {
        keys.delete(key)
      }
      return appStoreActions.updateSettings({ nativeChatBareReferenceExclusions: [...keys] })
    }
    exclusionsWrite = exclusionsWrite.then(save, save)
  }
  return (
    <SearchableSetting {...entry} forceVisible={forceVisible} className="py-3">
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={excluded}
        onChange={change}
      />
    </SearchableSetting>
  )
}
