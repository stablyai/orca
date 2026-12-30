import { useId } from 'react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserBrandIcon } from './BrowserBrandIcon'
import type { BrowserImportSourceOption } from '@/lib/browser/cookies/browser-data-import-model'

function profileLabel(profile: BrowserImportSourceOption): string {
  return profile.duplicateName && profile.browserFamily !== 'firefox'
    ? `${profile.profileName} · ${profile.profileDirectory}`
    : (profile.dropdownName ?? profile.profileName)
}

type BrowserDataImportSourceSelectProps = {
  options: readonly BrowserImportSourceOption[]
  selectedOption: BrowserImportSourceOption | null
  detectedBrowsersLoaded: boolean
  searchFailed: boolean
  onRetrySearch: () => void
  disabled: boolean
  onSelectKey: (key: string) => void
}

export function BrowserDataImportSourceSelect({
  options,
  selectedOption,
  detectedBrowsersLoaded,
  searchFailed,
  onRetrySearch,
  disabled,
  onSelectKey
}: BrowserDataImportSourceSelectProps): React.JSX.Element {
  const t = useTranslate()
  const fromLabelId = useId()
  if (options.length === 0 || !selectedOption) {
    if (searchFailed && !detectedBrowsersLoaded) {
      return (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-border/80 bg-card/60 px-4 py-5 text-center">
          <p className="text-xs text-muted-foreground">
            {t('browser.import.detectFailed', "Couldn't look for installed browsers.")}
          </p>
          <Button type="button" variant="outline" size="xs" onClick={onRetrySearch}>
            {t('browser.import.retry', 'Retry')}
          </Button>
        </div>
      )
    }
    return (
      <div className="rounded-xl border border-border/80 bg-card/60 px-4 py-5 text-center">
        <p className="text-xs text-muted-foreground">
          {detectedBrowsersLoaded
            ? t('browser.import.noBrowsers', 'No supported browsers found on this device.')
            : t('browser.import.detectingBrowsers', 'Looking for installed browsers…')}
        </p>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2.5">
      <span id={fromLabelId} className="w-8 shrink-0 text-xs text-muted-foreground">
        {t('browser.import.fromLabel', 'From')}
      </span>
      <Select value={selectedOption.key} onValueChange={onSelectKey} disabled={disabled}>
        <SelectTrigger
          size="sm"
          aria-labelledby={fromLabelId}
          className="h-9 flex-1 justify-between"
        >
          <SelectValue>
            <span className="flex min-w-0 items-center gap-2">
              <BrowserBrandIcon family={selectedOption.browserFamily} />
              <span className="truncate text-xs font-medium text-foreground">
                {selectedOption.browserLabel}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {profileLabel(selectedOption)}
              </span>
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt.key} value={opt.key}>
              <span className="flex min-w-0 items-center gap-2">
                <BrowserBrandIcon family={opt.browserFamily} />
                <span className="truncate font-medium">{opt.browserLabel}</span>
                <span className="truncate text-muted-foreground">{profileLabel(opt)}</span>
                {opt.account ? (
                  <span className="truncate text-2xs text-muted-foreground/80">
                    · {opt.account}
                  </span>
                ) : null}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
