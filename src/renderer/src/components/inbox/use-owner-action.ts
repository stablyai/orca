import { errorMessage } from '../../../../shared/errors/error-message'
import { useState } from 'react'

/** One owner action at a time on a card: `doing` names the one running, its refusal kept to show inline. */
export function useOwnerAction<Name extends string>(): {
  doing: Name | null
  error: string | null
  run: (name: Name, action: () => Promise<unknown>) => void
} {
  const [doing, setDoing] = useState<Name | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = (name: Name, action: () => Promise<unknown>): void => {
    setDoing(name)
    setError(null)
    action()
      .catch((failure: unknown) => setError(errorMessage(failure)))
      .finally(() => setDoing(null))
  }
  return { doing, error, run }
}
