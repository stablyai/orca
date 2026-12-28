import { useId, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function useSubmitAttempt(
  open = true
): [boolean, React.Dispatch<React.SetStateAction<boolean>>] {
  const [attempted, setAttempted] = useState(false)
  if (!open && attempted) {
    setAttempted(false)
  }
  return [attempted, setAttempted]
}

export function useFieldError(
  error: boolean | string | null,
  className = 'text-xs text-destructive'
) {
  const id = useId()
  const t = useTranslate()
  return {
    props: error ? ({ 'aria-invalid': true, 'aria-describedby': id } as const) : {},
    hint: error ? (
      <p id={id} role="alert" className={className}>
        {error === true ? t('forms.required', 'This field is required.') : error}
      </p>
    ) : null
  }
}

export function useRequiredField(value: string, serverError?: string) {
  const missing = !value.trim()
  const [attempted, setAttempted] = useSubmitAttempt(missing)
  const field = useFieldError(serverError ?? (attempted && missing))
  return {
    ...field,
    validate: (): boolean => {
      setAttempted(missing)
      return !missing
    }
  }
}
