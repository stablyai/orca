import { structuredSessionOpenFeedback } from './activate-ai-vault-structured-session'
import {
  defaultDeps,
  type StructuredSessionOpenAdapterDeps
} from './open-existing-structured-session'
import { revealStructuredSession } from './structured-session-restore'

export function sessionOpenDeps(
  signal?: AbortSignal
): (StructuredSessionOpenAdapterDeps & typeof structuredSessionOpenFeedback) | undefined {
  if (!signal) {
    return undefined
  }
  return {
    ...defaultDeps,
    ...structuredSessionOpenFeedback,
    signal,
    current: () => !signal.aborted,
    reveal: (target) => revealStructuredSession({ ...target, signal })
  }
}
