import { useTranslate } from '@/i18n/use-translate'
import { Info } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

type CodexBackendUsageSettingProps = Pick<
  AccountsPaneSectionModel,
  'settings' | 'updateSettings' | 'recordFeatureInteraction'
>

export function CodexBackendUsageSetting({
  settings,
  updateSettings,
  recordFeatureInteraction
}: CodexBackendUsageSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = t('accounts.codex.backendUsage.title', 'Codex usage from ChatGPT')
  const description = t(
    'accounts.codex.backendUsage.description',
    'Uses your Codex sign-in to read usage windows, reset credits, and inactive accounts from ChatGPT. Turn off to read usage through the Codex CLI only.'
  )
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={['codex', 'chatgpt', 'usage', 'credentials', 'rate limit', 'reset credits']}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-1">
        <Label htmlFor="codex-backend-usage" className="min-w-0">
          <span className="truncate">{title}</span>
        </Label>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('accounts.codex.backendUsage.about', 'About Codex usage from ChatGPT')}
              className="shrink-0"
            >
              <Info className="size-3.5 text-muted-foreground" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4} className="max-w-xs">
            {description}
          </TooltipContent>
        </Tooltip>
      </div>
      <span id="codex-backend-usage-description" className="sr-only">
        {description}
      </span>
      <Switch
        id="codex-backend-usage"
        aria-describedby="codex-backend-usage-description"
        checked={settings.codexBackendUsageEnabled !== false}
        onCheckedChange={(checked) => {
          recordFeatureInteraction('usage-tracking')
          updateSettings({ codexBackendUsageEnabled: checked })
        }}
      />
    </SearchableSetting>
  )
}
