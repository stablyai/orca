import React from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { PermissionsLink } from './LarkHearAppsNote'

/** In Who can ask's picker, for an app that may not look up the company's people yet. */
export function LarkFindColleaguesNote({
  permissionsUrl
}: {
  permissionsUrl: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs text-muted-foreground">
      <Trans
        i18n={i18n}
        defaults={t(
          'bots.lark.whoCanAsk.findColleagues',
          'To find any colleague by name, <permissions>let this app look people up</permissions>'
        )}
        components={{
          permissions: <PermissionsLink open={() => openAppHttpLink(permissionsUrl)} />
        }}
      />
    </p>
  )
}
