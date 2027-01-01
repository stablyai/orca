import { useState } from 'react'
import { errorMessage } from '#shared/errors/error-message'

/** Saving or disconnecting a secret provider: whether it is still running, and the error it ended with. */
export function useSecretProviderRequest() {
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const run = async (request: () => Promise<void>): Promise<void> => {
    setSaving(true)
    setErrorText(null)
    try {
      await request()
      setSaving(false)
    } catch (error) {
      setSaving(false)
      setErrorText(errorMessage(error))
    }
  }

  return { saving, errorText, run }
}
