import { useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function useBotFolderSave(onOpenChange: (open: boolean) => void) {
  const t = useTranslate()
  const inFlight = useRef(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const save = async (write: () => Promise<void>): Promise<void> => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setSaving(true)
    setFailed(false)
    await Promise.resolve()
      .then(write)
      .then(() => onOpenChange(false))
      .catch((error: unknown) => {
        console.error(error)
        setFailed(true)
      })
      .finally(() => {
        inFlight.current = false
        setSaving(false)
      })
  }

  return {
    save,
    saving,
    error: failed
      ? t('bots.folders.saveFailed', 'Couldn’t save the sidebar change. Try again.')
      : null
  }
}
