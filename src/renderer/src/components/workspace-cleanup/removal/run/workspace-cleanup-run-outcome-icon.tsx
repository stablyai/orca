import React from 'react'
import { Check, InfoIcon, TriangleAlert } from 'lucide-react'

export function WorkspaceCleanupRunOutcomeIcon({
  hasFailures,
  keptOnly = false
}: {
  hasFailures: boolean
  keptOnly?: boolean
}): React.JSX.Element {
  if (hasFailures) {
    return <TriangleAlert className="size-4 shrink-0 text-status-warning-text" aria-hidden="true" />
  }
  if (keptOnly) {
    return <InfoIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  }
  return <Check className="size-4 shrink-0 text-status-success" aria-hidden="true" />
}
