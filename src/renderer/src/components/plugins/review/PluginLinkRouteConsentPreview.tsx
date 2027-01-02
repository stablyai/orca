import { AlertTriangle } from 'lucide-react'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import { PluginReviewSection } from './plugin-review-dialog-layout'
import { Collapse } from '../../ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { linkRouteDestinationLabel } from '@/store/plugins/installation/plugin-consent-copy'

type LinkRoutePreview = NonNullable<PluginHostListEntry['linkRoutes']>[number]

export function PluginLinkRouteConsentPreview({
  routes
}: {
  routes: readonly LinkRoutePreview[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Collapse open={routes.length > 0}>
      <div className="px-3.5 pb-3 text-sm">
        <PluginReviewSection
          headingId="plugin-link-route-consent-heading"
          title={t(
            'auto.components.settings.PluginLinkRouteConsentPreview.heading',
            'Link destinations'
          )}
        >
          {routes.map((route) => (
            <div key={route.hostname} className="space-y-1 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs break-all text-foreground">
                  {route.hostname}
                </span>
                <span className="text-xs text-muted-foreground">
                  {linkRouteDestinationLabel(route.destination, t)}
                </span>
              </div>
              {route.description ? (
                <p className="text-xs leading-5 text-muted-foreground">{route.description}</p>
              ) : null}
              {route.conflict ? (
                <p
                  data-link-route-conflict
                  className="flex items-start gap-1.5 text-xs leading-5 text-foreground"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    {t(
                      'auto.components.settings.PluginLinkRouteConsentPreview.conflictWithEnabled',
                      'Another enabled plugin claims this hostname, so neither route works while both are enabled.'
                    )}
                  </span>
                </p>
              ) : null}
            </div>
          ))}
        </PluginReviewSection>
      </div>
    </Collapse>
  )
}
