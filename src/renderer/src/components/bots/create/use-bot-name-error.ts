// @protected-copy scope=file
import { useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { FIELD_ERROR } from './new-bot-bare-fields'
import { botErrorMessage } from '../core/bot-presentation'

export function useBotNameError(hostId: string, name: string, submitted: boolean) {
  const t = useTranslate()
  const [taken, setTaken] = useState<{ hostId: string; name: string; message: string } | null>(null)
  if (taken && (taken.hostId !== hostId || taken.name !== name)) {
    setTaken(null)
  }
  const showNameError = (error: unknown): boolean => {
    if (!(error instanceof Error) || error.message !== 'bot_name_taken') {
      return false
    }
    setTaken({ hostId, name, message: botErrorMessage(error) })
    return true
  }
  const field = useFieldError(
    taken?.message ?? (submitted && !name ? t('bots.new.validation.addName', 'Add a name') : null),
    FIELD_ERROR
  )
  return { ...field, taken: Boolean(taken), report: showNameError, clear: () => setTaken(null) }
}
