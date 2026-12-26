import { useTranslate } from '@/i18n/use-translate'
import type { ZcodePlanSite } from '../../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ZCODE_SEARCH_KEYWORDS } from '../accounts-zcode-plan-search'
import { zcodePlanSiteLabel } from './zcode-plan-site-label'

export function ZcodePlanSiteSetting({
  site,
  disabled,
  onSiteChange
}: {
  site: ZcodePlanSite | undefined
  disabled: boolean
  onSiteChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      title={t('auto.components.settings.ZcodePlanAccountsSection.siteTitle', 'Plan site')}
      description={t(
        'auto.components.settings.ZcodePlanAccountsSection.siteDescription',
        'Choose Z.AI for international plans or Zhipu BigModel for mainland China.'
      )}
      keywords={ZCODE_SEARCH_KEYWORDS}
      className="space-y-2 py-3"
    >
      <Label htmlFor="zcode-plan-site">
        {t('auto.components.settings.ZcodePlanAccountsSection.siteTitle', 'Plan site')}
      </Label>
      <Select value={site ?? ''} onValueChange={onSiteChange} disabled={disabled}>
        <SelectTrigger id="zcode-plan-site" size="sm" className="w-full">
          <SelectValue
            placeholder={t(
              'auto.components.settings.ZcodePlanAccountsSection.siteUnavailable',
              'Host plan site unavailable'
            )}
          />
        </SelectTrigger>
        <SelectContent>
          {(['zai', 'bigmodel'] as const).map((option) => (
            <SelectItem key={option} value={option}>
              {zcodePlanSiteLabel(option, t)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
