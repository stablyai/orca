import { useCallback, useLayoutEffect, useRef } from 'react'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import type { MobileSessionTab } from './mobile-session-tabs'
import { triggerError } from '../../platform/haptics/haptics'
import {
  copyMobileTabReference,
  prepareMobileTabReferenceWrite,
  type MobileTabReferenceTarget
} from './mobile-tab-reference-write'

export { prepareMobileTabReferenceWrite } from './mobile-tab-reference-write'
export type { MobileTabReferenceTarget } from './mobile-tab-reference-write'

type Input = {
  scopeKey: string
  headerMoreActionsTargetRef: { current: object | null }
  sessionTabsRef: { current: MobileSessionTab[] }
  activeSessionTabIdRef: { current: string | null }
  showToast: (message: string, duration?: number) => void
  copyTabIdLabel: string
  copiedLabel: string
  failedLabel: string
}

/** Validate against committed refs and format once, before any asynchronous clipboard work. */
export function useMobileSessionTabActions(input: Input) {
  const clipboard = useClipboardWriter()
  const scopeKeyRef = useRef(input.scopeKey)
  useLayoutEffect(() => {
    scopeKeyRef.current = input.scopeKey
  }, [input.scopeKey])
  const prepare = useCallback(
    (target: MobileTabReferenceTarget, requireActive: boolean): string | null =>
      prepareMobileTabReferenceWrite({ ...input, scopeKeyRef }, target, requireActive),
    [input, scopeKeyRef]
  )
  const copy = useCallback(
    async (target: MobileTabReferenceTarget, requireActive = true): Promise<void> => {
      await copyMobileTabReference(
        { ...input, scopeKeyRef },
        target,
        requireActive,
        clipboard.writeText,
        () => input.showToast(input.copiedLabel),
        () => {
          triggerError()
          input.showToast(input.failedLabel, 1500)
        }
      )
    },
    [clipboard, input, scopeKeyRef]
  )
  return { prepare, copy, label: input.copyTabIdLabel, scopeKey: input.scopeKey, scopeKeyRef }
}
