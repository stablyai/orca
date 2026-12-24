import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { getHostSettingUnsupportedNote, type useHostSetting } from '../host-scope/use-host-setting'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function SlackQuestionCardsExperimentalSetting({
  hostSetting,
  hostLabel,
  hostAvailable
}: {
  hostSetting: ReturnType<typeof useHostSetting<'experimentalSlackQuestionCards'>>
  hostLabel: string
  hostAvailable: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('settings.experimental.slackQuestionCards.title', 'Slack question cards for Bots')
  const description = t(
    'settings.experimental.slackQuestionCards.description',
    'Bots ask in Slack with a card when an item needs your answer.'
  )
  const copy =
    hostSetting.setting.state === 'error' || !hostAvailable
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : hostSetting.setting.state === 'unsupported' || hostSetting.readOnly
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : description
  const enabled = hostSetting.setting.state === 'ready' && hostSetting.setting.value
  const disabled = !hostAvailable || hostSetting.setting.state !== 'ready' || hostSetting.readOnly

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getExperimentalSearchEntry(t).slackQuestionCards.keywords}
      className="space-y-3 py-3"
      id="experimental-slack-question-cards"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{title}</Label>
          <p className="text-xs text-muted-foreground">{copy}</p>
        </div>
        <Switch
          aria-label={title}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={(checked) => void hostSetting.update(checked)}
        />
      </div>
    </SearchableSetting>
  )
}
