import { Check } from 'lucide-react'
import '../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getBrowserPaneSettingKeywords } from './browser-pane-search'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'

type BrowserHomePageSettingProps = {
  value: string
  onChange: (value: string) => void
  onSave: (url: string | null) => void
}

export function BrowserHomePageSetting({
  value,
  onChange,
  onSave
}: BrowserHomePageSettingProps): React.JSX.Element {
  const t = useTranslate()
  const { announce, message, clear, statusRegion } = useStatusAnnouncement(1800)
  return (
    <SearchableSetting
      title={t('auto.components.settings.BrowserHomePageSetting.9b9df9fe19', 'Default home page')}
      description={t(
        'auto.components.settings.BrowserHomePageSetting.6a37540f4b',
        'Leave blank to open an empty tab.'
      )}
      keywords={getBrowserPaneSettingKeywords('homePage')}
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label>
          {t('auto.components.settings.BrowserHomePageSetting.9b9df9fe19', 'Default home page')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.BrowserHomePageSetting.6a37540f4b',
            'Leave blank to open an empty tab.'
          )}
        </p>
      </div>
      <form
        className="flex min-w-0 max-w-full items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const trimmed = value.trim()
          const normalized = trimmed ? normalizeBrowserNavigationUrl(trimmed) : null
          if (trimmed && (!normalized || normalized === ORCA_BROWSER_BLANK_URL)) {
            return
          }
          onSave(normalized)
          announce(
            t('auto.components.settings.BrowserHomePageSetting.c6cbd1c105', 'Home page saved.')
          )
        }}
      >
        <Input
          value={value}
          onChange={(event) => {
            clear()
            onChange(event.target.value)
          }}
          placeholder={t(
            'auto.components.settings.BrowserHomePageSetting.37a30c5bfd',
            'https://google.com'
          )}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          density="compact"
          className="w-52 min-w-0"
        />
        <Button type="submit" size="sm" variant="outline" className="h-7 text-xs">
          {message ? <Check className="size-3.5 text-status-success" /> : null}
          {message
            ? t('agentCliUpdate.saved', 'Saved')
            : t('auto.components.settings.BrowserHomePageSetting.d4ddcd0056', 'Save')}
        </Button>
        {statusRegion}
      </form>
    </SearchableSetting>
  )
}
