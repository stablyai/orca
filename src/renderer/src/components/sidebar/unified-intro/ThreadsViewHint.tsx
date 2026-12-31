import { useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Popper } from 'radix-ui/internal'
import { Button } from '@/components/ui/button'
import { usePortalContainer } from '@/components/ui/portal-container-context'
import { useTranslate } from '@/i18n/use-translate'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import { finishLauncherIntro, showIntroSaveError, showThreadsList } from './launcher-intro'

const HEADING_ID = 'threads-view-hint-heading'

/** After Try it, on the button that switches the list. Stays until answered, so it is no Popover:
 *  that layer closes on outside presses and claims every Escape in the app. */
export function ThreadsViewHint({
  anchorRef
}: {
  anchorRef: React.RefObject<HTMLElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const container = usePortalContainer()
  const [saving, setSaving] = useState(false)
  function close(): void {
    finishLauncherIntro()
    focusOpenStartPage()
  }
  async function chooseThreads(): Promise<void> {
    setSaving(true)
    try {
      await showThreadsList()
      close()
    } catch {
      setSaving(false)
      showIntroSaveError()
    }
  }
  return (
    <Popper.Root>
      <Popper.Anchor virtualRef={anchorRef} />
      {createPortal(
        <Popper.Content
          role="group"
          aria-labelledby={HEADING_ID}
          side="bottom"
          align="end"
          alignOffset={-6}
          sideOffset={8}
          hideWhenDetached
          // Below dialogs (z-50), which can open while this waits.
          className="z-40 w-52 origin-(--radix-popper-transform-origin) rounded-lg bg-foreground p-2.5 text-xs text-background shadow-floating outline-none animate-in fade-in-0 motion-safe:zoom-in-95 motion-safe:slide-in-from-top-2"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !saving) {
              event.preventDefault()
              event.stopPropagation()
              close()
            }
          }}
        >
          <Popper.Arrow className="fill-foreground" />
          <div id={HEADING_ID} className="pr-6 font-semibold">
            {t('sidebar.unified.intro.threadsTitle', 'New: Threads view')}
          </div>
          <p className="mt-0.5 leading-snug opacity-75">
            {t('sidebar.unified.intro.threadsBody', 'All your chats in one list.')}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="mt-2.5"
            disabled={saving}
            {...keepPaneFocusPressProps}
            onClick={() => void chooseThreads()}
          >
            {t('sidebar.unified.intro.seeThreads', 'Show threads')}
          </Button>
          <button
            type="button"
            aria-label={t('sidebar.unified.intro.close', 'Close')}
            disabled={saving}
            {...keepPaneFocusPressProps}
            onClick={close}
            className="absolute top-1.5 right-1.5 grid size-6 cursor-pointer place-items-center rounded-md opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </Popper.Content>,
        container ?? document.body
      )}
    </Popper.Root>
  )
}
