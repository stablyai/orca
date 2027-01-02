import { useState } from 'react'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { elementSelectionKey } from '../grab/browser-multi-selection'

type CarriedAnnotationDraftKey = {
  owner: string
  key: string
  phase: 'open' | 'armed-carry' | 'carrying'
  anchorKey: string | null
  keyInSelection: boolean
}

function resolveCarriedAnnotationDraftKey(
  current: CarriedAnnotationDraftKey | null,
  owner: string,
  annotating: boolean,
  pending: BrowserGrabPayload | null,
  selected: readonly BrowserGrabPayload[],
  hasDraft: (key: string) => boolean
): CarriedAnnotationDraftKey | null {
  if (!annotating) {
    return null
  }
  const active = current !== null && current.owner === owner
  const contains = (key: string) => selected.some((payload) => elementSelectionKey(payload) === key)
  if (pending === null) {
    if (!active || current.phase === 'open' || selected.length === 0) {
      return null
    }
    const nowInSelection = contains(current.key)
    if (current.phase === 'carrying') {
      if (current.keyInSelection && !nowInSelection) {
        return null
      }
      return current.keyInSelection === nowInSelection
        ? current
        : {
            owner,
            key: current.key,
            phase: 'carrying',
            anchorKey: null,
            keyInSelection: nowInSelection
          }
    }
    return {
      owner,
      key: current.key,
      phase: 'carrying',
      anchorKey: null,
      keyInSelection: nowInSelection
    }
  }
  const pendingKey = elementSelectionKey(pending)
  if (!active) {
    return {
      owner,
      key: pendingKey,
      phase: 'open',
      anchorKey: pendingKey,
      keyInSelection: contains(pendingKey)
    }
  }
  if (current.phase === 'armed-carry') {
    return current
  }
  if (current.phase === 'carrying') {
    return {
      owner,
      key: current.key,
      phase: 'open',
      anchorKey: pendingKey,
      keyInSelection: contains(current.key)
    }
  }
  const nowInSelection = contains(current.key)
  const anchorChanged = current.anchorKey !== pendingKey
  const carriedRemoved = current.keyInSelection && !nowInSelection
  if (!anchorChanged && !carriedRemoved) {
    return current
  }
  // Follow retargeting and chip removal onto a free element key, but stay on the current key
  // while its element is still selected or when switching would overwrite another unsaved draft.
  if (current.key === pendingKey || nowInSelection || hasDraft(pendingKey)) {
    return anchorChanged || nowInSelection !== current.keyInSelection
      ? {
          owner,
          key: current.key,
          phase: 'open',
          anchorKey: pendingKey,
          keyInSelection: nowInSelection
        }
      : current
  }
  return {
    owner,
    key: pendingKey,
    phase: 'open',
    anchorKey: pendingKey,
    keyInSelection: contains(pendingKey)
  }
}

/** Picking more closes the card and moves its visual anchor, but continues the same draft. */
export function useCarriedAnnotationDraftKey(
  owner: string,
  annotating: boolean,
  pending: BrowserGrabPayload | null,
  selected: readonly BrowserGrabPayload[],
  hasDraft: (key: string) => boolean
): { pendingDraftKey: string | null; carryDraft: (key: string | null) => void } {
  const [carried, setCarried] = useState<CarriedAnnotationDraftKey | null>(null)
  const next = resolveCarriedAnnotationDraftKey(
    carried,
    owner,
    annotating,
    pending,
    selected,
    hasDraft
  )
  if (next !== carried) {
    setCarried(next)
  }
  return {
    pendingDraftKey: pending && annotating ? (next?.key ?? null) : null,
    carryDraft: (key) =>
      setCarried((prev) =>
        key === null
          ? null
          : prev?.owner === owner && prev.key === key && prev.phase === 'armed-carry'
            ? prev
            : { owner, key, phase: 'armed-carry', anchorKey: null, keyInSelection: false }
      )
  }
}
