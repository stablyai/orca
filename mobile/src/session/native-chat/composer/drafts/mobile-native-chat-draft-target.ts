import {
  mobileNativeChatDraftDestination,
  type MobileNativeChatDraftDestination
} from './mobile-native-chat-draft-inputs'
import { saveMobileNativeChatDraft } from './mobile-native-chat-draft-persistence'
import type { MobileNativeChatSavedTargetSelection } from './mobile-native-chat-saved-drafts'

const targets = new Map<string, MobileNativeChatSavedTargetSelection>()
const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach((l) => l())

export const mobileNativeChatDraftTargetScopes = (): string[] => [...targets.keys()]
export const readMobileNativeChatDraftTargetSelection = (
  key: string
): MobileNativeChatSavedTargetSelection | undefined => targets.get(key)

export function setMobileNativeChatDraftTargetSelection(
  target: string | MobileNativeChatDraftDestination,
  value: MobileNativeChatSavedTargetSelection | undefined
): boolean {
  const dest = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!dest.active) {
    return false
  }
  if (targets.get(dest.scope) === value) {
    return true
  }
  void (value === undefined ? targets.delete(dest.scope) : targets.set(dest.scope, value))
  saveMobileNativeChatDraft(dest.scope, 'immediate')
  notify()
  return true
}

export function restoreMobileNativeChatDraftTargetSelection(
  scope: string,
  value: MobileNativeChatSavedTargetSelection | undefined
): void {
  if (value && !targets.has(scope)) {
    targets.set(scope, value)
    notify()
  }
}

export function dropMobileNativeChatDraftTargetSelection(scope: string): boolean {
  const deleted = targets.delete(scope)
  if (deleted) {
    notify()
  }
  return deleted
}

export function subscribeToMobileNativeChatDraftTargets(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
