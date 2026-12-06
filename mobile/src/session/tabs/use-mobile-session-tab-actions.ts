import { useCallback, useRef } from 'react'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { formatTabReference } from '../../../../src/shared/tab-reference/tab-reference'
import type { MobileSessionTab } from './mobile-session-tabs'
import { mobileTabReference } from './mobile-tab-reference'
import { triggerError } from '../../platform/haptics/haptics'

export type MobileTabReferenceTarget = {
  scopeKey: string
  tabId: string
}

type Input = {
  scopeKey: string
  sessionTabsRef: { current: MobileSessionTab[] }
  activeSessionTabIdRef: { current: string | null }
  showToast: (message: string, duration?: number) => void
  copyTabIdLabel: string
  copiedLabel: string
  failedLabel: string
}

export function prepareMobileTabReferenceWrite(
  input: Pick<Input, 'scopeKey' | 'sessionTabsRef' | 'activeSessionTabIdRef'>,
  target: MobileTabReferenceTarget,
  requireActive: boolean
): string | null {
  if (target.scopeKey !== input.scopeKey) {
    return null
  }
  if (requireActive && input.activeSessionTabIdRef.current !== target.tabId) {
    return null
  }
  const tab = input.sessionTabsRef.current.find((candidate) => candidate.id === target.tabId)
  const reference = tab ? mobileTabReference(tab) : null
  return reference ? formatTabReference(reference) : null
}

/** Validate against committed refs and format once, before any asynchronous clipboard work. */
export function useMobileSessionTabActions(input: Input) {
  const clipboard = useClipboardWriter()
  const scopeKeyRef = useRef(input.scopeKey)
  scopeKeyRef.current = input.scopeKey
  const prepare = useCallback(
    (target: MobileTabReferenceTarget, requireActive: boolean): string | null =>
      prepareMobileTabReferenceWrite(input, target, requireActive),
    [input]
  )
  const copy = useCallback(
    async (target: MobileTabReferenceTarget, requireActive = true): Promise<void> => {
      const text = prepare(target, requireActive)
      if (!text) {
        return
      }
      try {
        await clipboard.writeText(text)
        input.showToast(input.copiedLabel)
      } catch {
        triggerError()
        input.showToast(input.failedLabel, 1500)
      }
    },
    [clipboard, prepare, input]
  )
  return { prepare, copy, label: input.copyTabIdLabel, scopeKey: input.scopeKey, scopeKeyRef }
}
