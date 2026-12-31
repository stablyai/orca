import { parseExactHostId } from '#shared/window-ownership/window-claim-codec'
import { parseWindowClaim } from '#shared/window-ownership/window-claims'
import {
  WINDOW_DROP_LABEL_MAX_CHARS,
  type WindowDropHighlightItem,
  type WindowDropHighlightRequest,
  type WindowDropLabel,
  type WindowDropTab,
  type WindowMovePlanAvailability
} from '#shared/window-ownership/window-ownership-contracts'
import { isPlainRecord } from '#shared/validation/plain-record'

function parseWindowDropLabel(raw: unknown): WindowDropLabel | null {
  if (!isPlainRecord(raw)) {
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

export function parseWindowDropTab(raw: unknown): WindowDropTab | null {
  if (!isPlainRecord(raw) || typeof raw.workspaceKey !== 'string') {
    return null
  }
  const hostId = parseExactHostId(raw.hostId)
  return hostId && typeof raw.canMoveToNewWindow === 'boolean'
    ? {
        hostId,
        workspaceKey: raw.workspaceKey,
        canMoveToNewWindow: raw.canMoveToNewWindow,
        ...(raw.canChangeWorkspace === true ? { canChangeWorkspace: true as const } : {})
      }
    : null
}

export function parseWindowDropHighlightRequest(raw: unknown): WindowDropHighlightRequest | null {
  if (
    !isPlainRecord(raw) ||
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y) ||
    typeof raw.detaches !== 'boolean'
  ) {
    return null
  }
  const at = { x: raw.x, y: raw.y, detaches: raw.detaches }
  if (raw.items === undefined) {
    return at
  }
  const label = parseWindowDropLabel(raw.label)
  const named = label ? { label } : {}
  if (!Array.isArray(raw.items)) {
    const tab = parseWindowDropTab(raw.items)
    return tab && { ...at, items: tab, ...named }
  }
  const items: WindowDropHighlightItem[] = []
  for (const entry of raw.items) {
    if (!isPlainRecord(entry)) {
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
        !isPlainRecord(a) ||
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
  return { ...at, items, ...named }
}
