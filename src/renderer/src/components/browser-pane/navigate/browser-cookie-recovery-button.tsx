import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export function BrowserCookieRecoveryButton(): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      size="sm"
      onClick={() => {
        appStoreActions.openSettingsTarget({
          pane: 'browser',
          repoId: null,
          sectionId: 'browser-session-cookies'
        })
        appStoreActions.openSettingsPage()
      }}
    >
      {t('browser.guestRecovery.openCookieSettings', 'Open cookie settings')}
    </Button>
  )
}
