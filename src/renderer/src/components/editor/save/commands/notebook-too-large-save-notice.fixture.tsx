import { useEffect } from 'react'
import { toast } from 'sonner'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Toaster } from '../../../ui/sonner'
import { notebookTooLargeToSaveMessage } from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { notifyIfNotebookTooLargeToSave } from './notebook-too-large-save-notice'

const FILE_ID = 'fixture-train.ipynb'

/** The host refused a save of a 141.3 MB notebook, as the app's toaster shows it. */
function notifyRefusedSave(): void {
  notifyIfNotebookTooLargeToSave(
    new Error(
      `Error invoking remote method 'fs:writeFile': Error: ${notebookTooLargeToSaveMessage(148_163_789)}`
    ),
    FILE_ID
  )
}

function RefusedSave({ language }: { language?: 'de' }): React.JSX.Element {
  useEffect(() => {
    if (language) {
      void setRendererUiLanguage(language).then(notifyRefusedSave)
    } else {
      notifyRefusedSave()
    }
    return () => {
      toast.dismiss(`notebook-too-large-to-save:${FILE_ID}`)
    }
  }, [language])
  return (
    // Why transform: it holds the fixed toaster inside the frame, where the capture can see it.
    <div className="relative h-[200px] [transform:translateZ(0)]">
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
    </div>
  )
}

async function toastShown(): Promise<void> {
  const deadline = performance.now() + 3000
  while (document.querySelector('[data-sonner-toast]')?.getAttribute('data-mounted') !== 'true') {
    if (performance.now() > deadline) {
      throw new Error('Timed out waiting for the toast')
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** Above the narrowest window the toast keeps one fixed width, so one shot covers every width. */
export const refusedSave = defineFixture({
  width: 640,
  render: () => <RefusedSave />,
  interact: toastShown
})

// Fixture pages share one i18n instance; run this shot last, then restart the server.
/** German, usually the longest Latin-script copy. */
export const refusedSaveGerman = defineFixture({
  width: 640,
  render: () => <RefusedSave language="de" />,
  interact: toastShown
})
