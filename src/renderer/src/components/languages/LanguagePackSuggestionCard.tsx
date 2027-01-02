import { useId } from 'react'
import { Trans } from 'react-i18next'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { IntroCardFrame } from '@/components/sidebar/unified-intro/IntroCardFrame'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { LanguageOfferProgressLabel } from './LanguagePackDiscoverySummary'
import type { LanguageOfferSummary } from './device-language-offer'
import type { LanguageOfferProgress } from './use-language-offer-action'

/** One-time nudge that a community translation matches the device language. */
export function LanguagePackSuggestionCard({
  offer,
  progress = null,
  error = null,
  onAccept,
  onClose
}: {
  offer: LanguageOfferSummary
  progress?: LanguageOfferProgress
  error?: string | null
  onAccept: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  return (
    <IntroCardFrame
      headingId={titleId}
      closeLabel={t('languages.suggestionClose', 'Close')}
      onClose={onClose}
    >
      <div className="p-3.5">
        <div id={titleId} className="text-[13.5px] leading-snug font-semibold">
          <Trans
            i18n={i18n}
            defaults={t('languages.suggestionTitle', 'Orca in <lang>{{language}}</lang>')}
            values={{ language: offer.name }}
            components={{ lang: <bdi lang={offer.locale} /> }}
          />
        </div>
        {error ? (
          <p role="alert" className="mt-1 text-[12.5px] leading-snug text-pretty text-destructive">
            {error}
          </p>
        ) : null}
        <div className="mt-3">
          {progress ? (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex min-h-9 items-center gap-2 text-[12.5px] text-muted-foreground"
            >
              <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />
              <span>
                <LanguageOfferProgressLabel offer={offer} progress={progress} />
              </span>
            </span>
          ) : (
            // Why: Button is nowrap/shrink-0 by default; let a long language name wrap instead.
            <Button
              variant="default"
              className="h-auto min-h-9 max-w-full whitespace-normal"
              onClick={onAccept}
            >
              {/* Why a span: Button is flex with a gap, which would split the label's text runs. */}
              <span>
                {error
                  ? t('languages.offerRetry', 'Try again')
                  : offer.installed
                    ? t('languages.suggestionUse', 'Use')
                    : t('languages.suggestionInstall', 'Install')}
              </span>
            </Button>
          )}
        </div>
      </div>
    </IntroCardFrame>
  )
}
