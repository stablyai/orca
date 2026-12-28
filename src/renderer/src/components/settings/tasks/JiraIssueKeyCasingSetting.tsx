import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { JiraIssueKeyCasing } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  JIRA_TITLE_MAX_LENGTH,
  resolveJiraTitleMaxLength
} from '#shared/workspace/naming/workspace-name'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl
} from '../form-controls/SettingsFormControls'
import { getJiraTitleLengthSearchEntry } from '../source-control/git-search'

export const JIRA_ISSUE_KEY_CASING_KEYWORDS = [
  'jira',
  'issue key',
  'branch naming',
  'uppercase',
  'lowercase'
]

export function getJiraIssueKeyCasingTitle(t: Translate = translate): string {
  return t('auto.components.settings.GitPane.8cdbaf4b03', 'Jira issue key case')
}

export function getJiraIssueKeyCasingDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.jiraIssueKeyCasingDescription',
    'Choose PROJ-123 or proj-123 in suggested workspace and branch names. Existing and manually entered names stay unchanged.'
  )
}

export function JiraIssueKeyCasingSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const value: JiraIssueKeyCasing =
    settings.jiraIssueKeyCasing === 'preserve' ? 'preserve' : 'lowercase'
  const title = getJiraIssueKeyCasingTitle(t)
  const description = getJiraIssueKeyCasingDescription(t)

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={JIRA_ISSUE_KEY_CASING_KEYWORDS}
      className="max-w-none"
    >
      <SettingsRow
        label={title}
        description={description}
        alignTop
        control={
          <SettingsSegmentedControl<JiraIssueKeyCasing>
            value={value}
            onChange={(nextValue) => {
              if (nextValue !== value) {
                void updateSettings({ jiraIssueKeyCasing: nextValue })
              }
            }}
            ariaLabel={title}
            size="sm"
            options={[
              {
                value: 'lowercase',
                label: t(
                  'auto.components.settings.GitPane.jiraIssueKeyCasingLowercase',
                  'Lowercase'
                )
              },
              {
                value: 'preserve',
                label: t(
                  'auto.components.settings.GitPane.jiraIssueKeyCasingPreserve',
                  'Uppercase key'
                )
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}

export function JiraTitleLengthSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const { title, description, keywords } = getJiraTitleLengthSearchEntry(useTranslate())
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={keywords}
      className="max-w-none"
    >
      <NumberField
        label={title}
        description={description}
        value={resolveJiraTitleMaxLength(settings.jiraIssueTitleMaxLength)}
        min={1}
        max={JIRA_TITLE_MAX_LENGTH}
        integer
        onChange={(value) => updateSettings({ jiraIssueTitleMaxLength: value })}
        onClear={() => void updateSettings({ jiraIssueTitleMaxLength: undefined })}
      />
    </SearchableSetting>
  )
}
