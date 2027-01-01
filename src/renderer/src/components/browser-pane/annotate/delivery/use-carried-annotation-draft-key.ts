import { useState } from 'react'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { browserAnnotationDraftKey } from './use-browser-annotation-drafts'

/** Picking more closes the card and moves its visual anchor, but continues the same draft. */
export function useCarriedAnnotationDraftKey(
  owner: string,
  annotating: boolean,
  pending: BrowserGrabPayload | null,
  selected: readonly BrowserGrabPayload[]
): { pendingDraftKey: string | null; carryDraft: (key: string | null) => void } {
  const [carried, setCarried] = useState<{ owner: string; key: string } | null>(null)
  const carriedKey =
    carried &&
    annotating &&
    carried.owner === owner &&
    selected.some((payload) => browserAnnotationDraftKey(payload) === carried.key)
      ? carried.key
      : null
  if (carried && carriedKey === null) {
    setCarried(null)
  }
  return {
    pendingDraftKey: pending ? (carriedKey ?? browserAnnotationDraftKey(pending)) : null,
    carryDraft: (key) => setCarried(key === null ? null : { owner, key })
  }
}
