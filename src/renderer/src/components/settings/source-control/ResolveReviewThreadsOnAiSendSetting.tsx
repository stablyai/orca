import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { shouldResolveReviewThreadsOnAiSend } from '../../../../../shared/source-control/hosted-review/review-thread-ai-send-settings'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch } from '../search/settings-search'

const RESOLVE_REVIEW_THREADS_ON_AI_SEND_KEYWORDS = [
  'resolve',
  'review thread',
  'review comments',
  'pull request',
  'merge request',
  'send to ai',
  'resolve with ai',
  'unresolved'
]

function getTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.resolveReviewThreadsOnAiSendTitle',
    'Resolve review threads when sent to an agent'
  )
}

function getDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.resolveReviewThreadsOnAiSendDescription',
    'When an agent accepts the review comments you send it, resolve their threads on the PR or MR. Turn this off to leave the threads open until you resolve them yourself.'
  )
}

/** The Git pane's search catalog entry; shares the row's text so both match the same queries. */
export function getResolveReviewThreadsOnAiSendSearchEntry(t?: Translate): {
  title: string
  description: string
  keywords: string[]
} {
  return {
    title: getTitle(t),
    description: getDescription(t),
    keywords: [...RESOLVE_REVIEW_THREADS_ON_AI_SEND_KEYWORDS]
  }
}

export function resolveReviewThreadsOnAiSendMatchesSearch(
  searchQuery: string,
  t?: Translate
): boolean {
  return matchesSettingsSearch(searchQuery, {
    title: getTitle(t),
    description: getDescription(t),
    keywords: RESOLVE_REVIEW_THREADS_ON_AI_SEND_KEYWORDS
  })
}

export function ResolveReviewThreadsOnAiSendSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const title = getTitle(t)
  const description = getDescription(t)
  const checked = shouldResolveReviewThreadsOnAiSend(settings)
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={RESOLVE_REVIEW_THREADS_ON_AI_SEND_KEYWORDS}
      className="max-w-none"
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={checked}
        onChange={() => void updateSettings({ resolveReviewThreadsOnAiSend: !checked })}
      />
    </SearchableSetting>
  )
}
