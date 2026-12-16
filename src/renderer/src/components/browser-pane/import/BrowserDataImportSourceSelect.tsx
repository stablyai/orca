import { useId } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserBrandIcon } from './BrowserBrandIcon'
import type { BrowserImportSourceOption } from './browser-data-import-model'

type BrowserDataImportSourceSelectProps = {
  options: readonly BrowserImportSourceOption[]
  sourceHost: string | null
  detectorUnavailable: boolean
  selectedOption: BrowserImportSourceOption | null
  detectedBrowsersLoaded: boolean
  disabled: boolean
  onSelectKey: (key: string) => void
}

export function BrowserDataImportSourceSelect({
  options,
  sourceHost,
  detectorUnavailable,
  selectedOption,
  detectedBrowsersLoaded,
  disabled,
  onSelectKey
}: BrowserDataImportSourceSelectProps): React.JSX.Element {
  const t = useTranslate()
  const fromLabelId = useId()
  if (options.length === 0 || !selectedOption) {
    return (
      <div className="rounded-xl border border-border/80 bg-card/60 px-4 py-5 text-center">
        <p className="wrap-anywhere text-xs text-muted-foreground">
          {!detectedBrowsersLoaded
            ? t('browser.import.detectingBrowsers', 'Looking for installed browsers…')
            : detectorUnavailable
              ? t(
                  'browser.import.detectionUnavailable',
                  'Couldn’t check for browsers. Reopen the importer to try again.'
                )
              : sourceHost
                ? t(
                    'browser.import.noBrowsersOnServer',
                    'No supported browsers found on the server {{host}}.',
                    { host: sourceHost }
                  )
                : t('browser.import.noBrowsers', 'No supported browsers found on this device.')}
        </p>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div
        id={fromLabelId}
        className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground"
      >
        <span>{t('browser.import.fromLabel', 'From')}</span>
        <span className="text-right wrap-anywhere">
          {sourceHost
            ? t('browser.import.fromServer', 'Server · {{host}}', { host: sourceHost })
            : t('browser.import.fromComputer', 'This computer')}
        </span>
      </div>
      <Select value={selectedOption.key} onValueChange={onSelectKey} disabled={disabled}>
        <SelectTrigger
          size="sm"
          aria-labelledby={fromLabelId}
          className="h-9 w-full min-w-0 justify-between"
        >
          <SelectValue>
            <span className="flex min-w-0 items-center gap-2">
              <BrowserBrandIcon family={selectedOption.browserFamily} />
              <span className="truncate text-xs font-medium text-foreground">
                {selectedOption.browserLabel}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {selectedOption.profileName}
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
                <span className="truncate text-muted-foreground">{opt.profileName}</span>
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
