import { Info } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../ui/card'
import { NoticeCloseButton } from '../../../ui/notice-close-button'
import { useTranslate } from '@/i18n/use-translate'

export function CodexSharedSettingsNoticeCardBody({
  onDismiss
}: {
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Card
      role="complementary"
      aria-labelledby="codex-shared-settings-notice-heading"
      className="relative"
    >
      <NoticeCloseButton
        label={t('terminal.codexSharedSettingsNotice.dismiss', 'Dismiss')}
        onClick={onDismiss}
      />
      <CardHeader>
        <div className="flex items-center gap-2">
          <Info className="size-4 text-muted-foreground" />
          <CardTitle id="codex-shared-settings-notice-heading">
            {t('terminal.codexSharedSettingsNotice.title', 'Codex in Quibo now uses ~/.codex')}
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        <CardDescription>
          {t(
            'terminal.codexSharedSettingsNotice.description',
            'Codex may ask again to trust folders or approve commands. Re-add any MCP servers you added only in Quibo.'
          )}
        </CardDescription>
      </CardContent>
    </Card>
  )
}
