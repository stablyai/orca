import type { Translate } from '@/i18n/use-translate'
import type { ZcodePlanSite } from '../../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'

export function zcodePlanSiteLabel(site: ZcodePlanSite, t: Translate): string {
  if (site === 'bigmodel') {
    return t(
      'auto.components.settings.ZcodePlanAccountsSection.site.bigmodel',
      'Zhipu · BigModel (open.bigmodel.cn)'
    )
  }
  return t('auto.components.settings.ZcodePlanAccountsSection.site.zai', 'Z.AI (z.ai)')
}
