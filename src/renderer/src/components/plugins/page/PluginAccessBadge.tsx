import { AlertTriangle, ChevronDown } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { Badge } from '../../ui/badge'
import type { PluginTrust } from '@/store/plugins/installation/plugin-access-profile'
import { pluginTrustLabel } from '@/store/plugins/installation/plugin-consent-copy'
import { PLUGIN_CONSENT_ANCHOR_ID } from '../review/PluginInstallConsent'

/** The header's access level; jumps to the consent, which says what it means. */
export function PluginAccessBadge({ trust }: { trust: PluginTrust }): React.JSX.Element {
  const t = useTranslate()
  const jump = (): void => {
    const section = document.getElementById(PLUGIN_CONSENT_ANCHOR_ID)
    section?.scrollIntoView({ behavior: motionSafeScrollBehavior(), block: 'start' })
    section?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true })
  }
  return (
    <span className="plugin-security-chrome inline-flex">
      <Badge asChild variant={trust.worker ? 'warning' : 'outline'}>
        <button type="button" aria-controls={PLUGIN_CONSENT_ANCHOR_ID} onClick={jump}>
          {trust.worker ? <AlertTriangle aria-hidden="true" /> : null}
          {pluginTrustLabel(trust, t)}
          <ChevronDown aria-hidden="true" />
        </button>
      </Badge>
    </span>
  )
}
