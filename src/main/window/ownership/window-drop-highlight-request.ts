import { parseWindowClaim } from '../../../shared/window-ownership/window-claims'
import {
  WINDOW_DROP_LABEL_MAX_CHARS,
  type WindowDropHighlightItem,
  type WindowDropHighlightRequest,
  type WindowDropLabel,
  type WindowMovePlanAvailability
} from '../../../shared/window-ownership/window-ownership-contracts'

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function parseWindowDropLabel(raw: unknown): WindowDropLabel | null {
  if (!isRecord(raw)) {
    return null
  }
  if (raw.kind === 'name') {
    const name = raw.name
    return typeof name === 'string' && name && name.length <= WINDOW_DROP_LABEL_MAX_CHARS
      ? { kind: 'name', name }
      : null
  }
  const { of, count } = raw
  return raw.kind === 'count' &&
    (of === 'bots' || of === 'workspaces' || of === 'items') &&
    typeof count === 'number' &&
    Number.isInteger(count) &&
    count > 1
    ? { kind: 'count', of, count }
    : null
}

export function parseWindowDropHighlightRequest(raw: unknown): WindowDropHighlightRequest | null {
  if (
    !isRecord(raw) ||
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y)
  ) {
    return null
  }
  if (raw.items === undefined) {
    return { x: raw.x, y: raw.y }
  }
  if (!Array.isArray(raw.items)) {
    return null
  }
  const items: WindowDropHighlightItem[] = []
  for (const entry of raw.items) {
    if (!isRecord(entry)) {
      return null
    }
    const claim = parseWindowClaim(entry.claim)
    if (!claim || claim.kind === 'group') {
      return null
    }
    let availability: WindowMovePlanAvailability | undefined
    if (entry.availability !== undefined) {
      const a = entry.availability
      if (
        !isRecord(a) ||
        typeof a.available !== 'boolean' ||
        (a.allowReleaseWhenUnavailable !== undefined &&
          typeof a.allowReleaseWhenUnavailable !== 'boolean') ||
        (a.isBotHome !== undefined && typeof a.isBotHome !== 'boolean')
      ) {
        return null
      }
      availability = {
        available: a.available,
        ...(a.allowReleaseWhenUnavailable ? { allowReleaseWhenUnavailable: true } : {}),
        ...(a.isBotHome ? { isBotHome: true } : {})
      }
    }
    items.push(availability ? { claim, availability } : { claim })
  }
  const label = parseWindowDropLabel(raw.label)
  return { x: raw.x, y: raw.y, items, ...(label ? { label } : {}) }
}
