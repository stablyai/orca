import {
  GRAB_BUDGET,
  type BrowserGrabPayload
} from '#shared/browser/element-grab/browser-grab-types'
import { browserGrabTargetFrame } from '#shared/browser/element-grab/browser-grab-target-frame'
import { sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

export function elementSelectionKey(payload: BrowserGrabPayload): string {
  const frame = browserGrabTargetFrame(payload)
  return [payload.page.sanitizedUrl, ...(frame ? [frame] : []), payload.target.selector].join('\n')
}

export function toggleSelectedPayload(
  list: readonly BrowserGrabPayload[],
  payload: BrowserGrabPayload
): { list: BrowserGrabPayload[]; action: 'added' | 'removed' | 'limit' } {
  const key = elementSelectionKey(payload)
  const existingIndex = list.findIndex((item) => elementSelectionKey(item) === key)
  if (existingIndex !== -1) {
    return {
      list: list.filter((_, index) => index !== existingIndex),
      action: 'removed'
    }
  }
  if (list.length >= GRAB_BUDGET.maxSelectedElements) {
    return { list: [...list], action: 'limit' }
  }
  return { list: [...list, payload], action: 'added' }
}

export function addSelectedPayload(
  list: readonly BrowserGrabPayload[],
  payload: BrowserGrabPayload
): { list: BrowserGrabPayload[]; action: 'added' | 'exists' | 'limit' } {
  const key = elementSelectionKey(payload)
  if (list.some((item) => elementSelectionKey(item) === key)) {
    return { list: [...list], action: 'exists' }
  }
  if (list.length >= GRAB_BUDGET.maxSelectedElements) {
    return { list: [...list], action: 'limit' }
  }
  return { list: [...list, payload], action: 'added' }
}

export function removeSelectedPayloadAt(
  list: readonly BrowserGrabPayload[],
  index: number
): BrowserGrabPayload[] {
  if (index < 0 || index >= list.length) {
    return [...list]
  }
  return list.filter((_, itemIndex) => itemIndex !== index)
}

export function replaceSelectedPayloadAt(
  list: readonly BrowserGrabPayload[],
  index: number,
  next: BrowserGrabPayload
): BrowserGrabPayload[] {
  if (index < 0 || index >= list.length) {
    return [...list]
  }
  const nextKey = elementSelectionKey(next)
  const duplicateIndex = list.findIndex(
    (item, itemIndex) => itemIndex !== index && elementSelectionKey(item) === nextKey
  )
  if (duplicateIndex !== -1) {
    return list.filter((_, itemIndex) => itemIndex !== index)
  }
  return list.map((item, itemIndex) => (itemIndex === index ? next : item))
}

export function selectedElementChipLabel(payload: BrowserGrabPayload): string {
  const raw =
    payload.target.accessibility.accessibleName ||
    payload.target.textSnippet ||
    payload.target.selector
  const compact = raw.replace(/\s+/g, ' ').trim()
  return compact.length > 32 ? `${sliceAtGraphemeCodeUnitLimit(compact, 29)}...` : compact
}
