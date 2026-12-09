import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../store/index'
import { firstLaunchTelemetryNotice } from '../../../../../shared/telemetry/telemetry-settings-types'
import { X } from 'lucide-react'

import { Button } from '../../ui/button'
import {
  acknowledgeBanner,
  PRIVACY_URL,
  setOptIn as telemetrySetOptIn
} from '../../../diagnostics/telemetry/telemetry'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

type FirstLaunchBannerProps = {
  inline: boolean
  notice: 'fresh' | 'legacy'
  fetchSettings: () => Promise<void>
}

export function FirstLaunchBanner({
  inline,
  notice,
  fetchSettings
}: FirstLaunchBannerProps): React.JSX.Element {
  const t = useTranslate()
  // Prevent duplicate opt-outs being retagged as settings-origin on a second click.
  const [inFlight, setInFlight] = useState(false)
  const mountedRef = useMountedRef()

  const [failed, setFailed] = useState(false)
  const resolve = async (optOut: boolean): Promise<void> => {
    if (inFlight) {
      return
    }
    setInFlight(true)
    setFailed(false)
    try {
      await (optOut ? telemetrySetOptIn(false, true) : acknowledgeBanner(notice === 'fresh'))
      await fetchSettings()
      if (mountedRef.current) {
        setFailed(firstLaunchTelemetryNotice(useAppStore.getState().settings?.telemetry) === notice)
      }
    } catch {
      if (mountedRef.current) {
        setFailed(true)
      }
    } finally {
      if (mountedRef.current) {
        setInFlight(false)
      }
    }
  }

  return (
    // Keep the fixed notice clear of macOS traffic lights; its dismiss button anchors to this container.
    <div
      className={cn(
        'flex items-start gap-4 rounded-lg border border-border bg-card/95 py-3 pl-4 pr-3',
        inline
          ? 'relative mt-3 shrink-0'
          : 'fixed left-1/2 top-2 z-40 w-[min(44.625rem,calc(100vw-2rem))] -translate-x-1/2 shadow-lg backdrop-blur'
      )}
      role="region"
      aria-label={t('auto.components.FirstLaunchBanner.fcbee32f08', 'Telemetry notice')}
      aria-live="polite"
    >
      {/* Let text shrink without wrapping the action column. */}
      <div className="flex-1 space-y-0.5 pr-1 text-sm">
        <p className="font-medium leading-snug">
          {notice === 'fresh'
            ? t('telemetry.notice.fresh.title', 'Product usage sharing is on by default')
            : t(
                'auto.components.FirstLaunchBanner.9784b4d7bc',
                'Help us decide what to build next'
              )}
        </p>
        <p className="text-xs leading-snug text-muted-foreground">
          {notice === 'fresh'
            ? t(
                'telemetry.notice.fresh.body',
                'Official desktop builds share usage counts with a random installation ID. File contents, prompts, and terminal output are excluded. You can opt out here or in Settings → Privacy & Telemetry. Environment and organization settings can also disable sharing.'
              )
            : t(
                'auto.components.FirstLaunchBanner.958d2cc31b',
                'Anonymous counts of which features you use help us prioritize what to build. No file contents, prompts, terminal output, or anything that identifies you. Change anytime in Settings -> Privacy & Telemetry.'
              )}{' '}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={(event) => openAppHttpLink(PRIVACY_URL, { event })}
          >
            {t('auto.components.FirstLaunchBanner.d1deebb050', 'Privacy policy')}
          </button>
          .
        </p>
        {failed && (
          <p role="alert" className="text-xs text-destructive">
            {t('telemetry.notice.writeFailed', 'Couldn’t confirm your choice. Please try again.')}
          </p>
        )}
      </div>
      {/* Keep explicit opt-out visually distinct from the default acknowledgement. */}
      <div className="flex shrink-0 items-center gap-2 self-center pr-6">
        <Button
          variant="outline"
          size="sm"
          onClick={() => void resolve(true)}
          disabled={inFlight}
          className="border-border/60 text-muted-foreground"
        >
          {t('auto.components.FirstLaunchBanner.fc5cc29955', 'Opt out')}
        </Button>
        <Button size="sm" onClick={() => void resolve(false)} disabled={inFlight}>
          {t('auto.components.FirstLaunchBanner.94cc673726', 'Got it')}
        </Button>
      </div>
      <button
        type="button"
        aria-label={t('auto.components.FirstLaunchBanner.b9e1b966c7', 'Dismiss notice')}
        onClick={() => void resolve(false)}
        disabled={inFlight}
        className="absolute right-1.5 top-1.5 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
