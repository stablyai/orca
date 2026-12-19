import { useState } from 'react'
import { Eye, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import './app-rail-intro.css'

/**
 * Preview mode: an accent outline around the whole window plus a bar hanging from the top edge, so the mode stays
 * obvious on any screen size. Nothing is saved until Keep it.
 */
export function AppRailIntroPreviewBar({
  onKeep,
  onGoBack
}: {
  onKeep: () => Promise<void>
  onGoBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)

  const keep = (): void => {
    if (saving) {
      return
    }
    setSaving(true)
    // Success unmounts the bar; a failure leaves it up to retry.
    void onKeep().finally(() => setSaving(false))
  }

  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-50 shadow-[inset_0_0_0_2px_color-mix(in_srgb,var(--unread)_85%,transparent),inset_0_0_40px_-6px_color-mix(in_srgb,var(--unread)_35%,transparent)] animate-in fade-in-0"
      />
      <div
        role="region"
        aria-label={t('appRail.intro.previewRegion', 'App rail preview')}
        data-app-rail-intro-preview-bar=""
        className="orca-app-rail-intro-bar titlebar-no-drag fixed top-1.5 left-1/2 z-50 flex min-h-11 w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap justify-center max-sm:top-10 items-center gap-3 rounded-xl border border-[color-mix(in_srgb,var(--unread)_55%,transparent)] bg-[color-mix(in_srgb,var(--unread)_16%,var(--notice-surface))] pr-1.5 pl-2 whitespace-nowrap text-popover-foreground animate-in fade-in-0 motion-safe:slide-in-from-top-4"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !saving) {
            event.stopPropagation()
            onGoBack()
          }
        }}
      >
        <span className="grid size-7 place-items-center max-[320px]:hidden rounded-lg bg-unread text-white">
          <Eye className="size-[15px]" strokeWidth={2} aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-col leading-tight whitespace-normal max-[480px]:hidden">
          <span className="text-[13px] font-semibold">
            {t('appRail.intro.previewTitle', 'You’re previewing the App rail')}
          </span>
          <span className="text-[11.5px] text-(--notice-description)">
            {t('appRail.intro.previewBody', 'Keep it to save your rail choices.')}
          </span>
        </span>
        <span
          aria-hidden="true"
          className="h-[22px] w-px bg-(--notice-border) max-[480px]:hidden"
        />
        <Button
          variant="outline"
          size="sm-notice"
          aria-disabled={saving || undefined}
          onClick={() => {
            if (!saving) {
              onGoBack()
            }
          }}
        >
          {t('appRail.intro.goBack', 'Go back')}
        </Button>
        {/* Why aria-disabled, not disabled: the pressed button keeps focus while the save runs. */}
        <Button
          size="sm-notice"
          onClick={keep}
          aria-disabled={saving || undefined}
          aria-busy={saving || undefined}
        >
          {saving ? (
            <LoaderCircle
              className="size-3 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : null}
          {t('appRail.intro.keep', 'Keep it')}
        </Button>
      </div>
    </>
  )
}
