import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { PopoverArrow, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { focusOpenStartPage } from '@/lib/workspace/creation/start-page-field-focus'
import {
  finishLauncherIntro,
  showIntroSaveError,
  showThreadsList,
  useLauncherIntro
} from './launcher-intro'

const HEADING_ID = 'threads-view-hint-heading'

/** After Try it, on the button that switches the list, so it also shows where to switch back. */
export function ThreadsViewHint(): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  async function chooseThreads(): Promise<void> {
    setSaving(true)
    try {
      await showThreadsList()
      if (useLauncherIntro.getState().open) {
        finishLauncherIntro()
        focusOpenStartPage()
      }
    } catch {
      setSaving(false)
      showIntroSaveError()
    }
  }
  return (
    <PopoverContent
      // Not a dialog, which would hold back the launcher's own focus.
      role="group"
      aria-labelledby={HEADING_ID}
      side="bottom"
      align="end"
      alignOffset={-6}
      sideOffset={8}
      tone="inverted"
      className="w-52"
      // The launcher's box holds the keyboard; only a press elsewhere closes this.
      onOpenAutoFocus={(event) => event.preventDefault()}
      onFocusOutside={(event) => event.preventDefault()}
    >
      <PopoverArrow tone="inverted" />
      <div id={HEADING_ID} className="font-semibold">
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
        onClick={() => void chooseThreads()}
      >
        {t('sidebar.unified.intro.seeThreads', 'Show threads')}
      </Button>
    </PopoverContent>
  )
}
