import type { WorktreeCreateBaseFallback } from '../../../../../../shared/worktree/create-types'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'

const notices: WorktreeCreateBaseFallback[] = []
const listeners = createListenerSet()

export function requestWorktreeBaseFallbackNotice(notice: WorktreeCreateBaseFallback): void {
  notices.push(notice)
  listeners.notify()
}

export function dismissWorktreeBaseFallbackNotice(): void {
  if (notices.shift()) {
    listeners.notify()
  }
}

export function getWorktreeBaseFallbackNotice(): WorktreeCreateBaseFallback | null {
  return notices[0] ?? null
}

export const subscribeWorktreeBaseFallbackNotice = listeners.subscribe
