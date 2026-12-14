import { toast } from 'sonner'
import '../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getBrowserPaneSettingKeywords } from './browser-pane-search'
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
  return (
    <SearchableSetting
      title={t('auto.components.settings.BrowserHomePageSetting.9b9df9fe19', 'Default home page')}
      description={t(
        'auto.components.settings.BrowserHomePageSetting.6a37540f4b',
        'URL opened when creating a new browser tab. Leave empty to open a blank tab.'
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
            'URL opened when creating a new browser tab. Leave empty to open a blank tab.'
          )}
        </p>
      </div>
      <form
        className="flex min-w-0 max-w-full items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const trimmed = value.trim()
          if (!trimmed) {
            onSave(null)
            return
          }
          const normalized = normalizeBrowserNavigationUrl(trimmed)
          if (normalized && normalized !== ORCA_BROWSER_BLANK_URL) {
            onSave(normalized)
            toast.success(
              t('auto.components.settings.BrowserHomePageSetting.c6cbd1c105', 'Home page saved.')
            )
          }
        }}
      >
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value)}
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
          {t('auto.components.settings.BrowserHomePageSetting.d4ddcd0056', 'Save')}
        </Button>
      </form>
    </SearchableSetting>
  )
}
