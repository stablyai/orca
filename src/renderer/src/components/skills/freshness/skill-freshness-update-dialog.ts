import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

type SkillFreshnessUpdateDialogRequest = { target?: BundledSkillTarget | null }

let pendingOpen: SkillFreshnessUpdateDialogRequest | null = null
const listeners = createListenerSet()

// Retain requests as an external snapshot so a nudge action cannot race dialog subscription.
export function requestSkillFreshnessUpdateDialog(target?: BundledSkillTarget | null): void {
  pendingOpen = { target }
  listeners.notify()
}

export function consumeSkillFreshnessUpdateDialogRequest(): boolean {
  const requested = pendingOpen !== null
  pendingOpen = null
  if (requested) {
    listeners.notify()
  }
  return requested
}

export function getSkillFreshnessUpdateDialogRequest(): boolean {
  return pendingOpen !== null
}

export function getSkillFreshnessUpdateDialogOpenRequest(): SkillFreshnessUpdateDialogRequest | null {
  return pendingOpen
}

export const subscribeSkillFreshnessUpdateDialog = listeners.subscribe
