import { formatTabReference } from '../../../../src/shared/tab-reference/tab-reference'
import type { MobileSessionTab } from './mobile-session-tabs'
import { mobileTabReference } from './mobile-tab-reference'

export type MobileTabReferenceTarget = {
  scopeKey: string
  tabId: string
  openTarget: object
}

type PrepareInput = {
  scopeKeyRef: { current: string }
  headerMoreActionsTargetRef: { current: object | null }
  sessionTabsRef: { current: MobileSessionTab[] }
  activeSessionTabIdRef: { current: string | null }
}

/** Validate the committed scope and exact menu opening, then format once before any await. */
export function prepareMobileTabReferenceWrite(
  input: PrepareInput,
  target: MobileTabReferenceTarget,
  requireActive: boolean
): string | null {
  if (
    target.scopeKey !== input.scopeKeyRef.current ||
    input.headerMoreActionsTargetRef.current !== target.openTarget
  ) {
    return null
  }
  if (requireActive && input.activeSessionTabIdRef.current !== target.tabId) {
    return null
  }
  const tab = input.sessionTabsRef.current.find((candidate) => candidate.id === target.tabId)
  const reference = tab ? mobileTabReference(tab) : null
  return reference ? formatTabReference(reference) : null
}

export async function copyMobileTabReference(
  input: PrepareInput,
  target: MobileTabReferenceTarget,
  requireActive: boolean,
  writeText: (text: string) => Promise<void>,
  onCopied: () => void,
  onFailed: () => void
): Promise<void> {
  const text = prepareMobileTabReferenceWrite(input, target, requireActive)
  if (!text) {
    return
  }
  try {
    await writeText(text)
    onCopied()
  } catch {
    onFailed()
  }
}
