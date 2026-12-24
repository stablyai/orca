// Layout-owner builds: an empty split group the window drew is main's too, so main's frames keep it.

import type { AppState } from '@/store/types'
import { newGroupSplitOf } from './layout-owner-new-group-split'
import { sendLayoutApply } from './layout-apply-send'

const DRAWN = { apply: () => {}, asToday: () => {}, drawn: true } as const

const pendingEmptyGroupCreates = new Map<string, Promise<boolean>>()

function emptyGroupKey(worktreeId: string, groupId: string): string {
  return `${worktreeId}\0${groupId}`
}

/** Resolves once an in-flight `createEmptyGroup` finishes (true when main applied it), or null if none is pending. */
export function pendingEmptyGroupCreation(
  worktreeId: string,
  groupId: string
): Promise<boolean> | null {
  return pendingEmptyGroupCreates.get(emptyGroupKey(worktreeId, groupId)) ?? null
}

/** After the window drew `groupId` empty; the workspace's only group needs no main copy. */
export function sendEmptyGroupCreated(state: AppState, worktreeId: string, groupId: string): void {
  const placed = newGroupSplitOf(state, worktreeId, groupId, '')
  if (!placed) {
    return
  }
  const key = emptyGroupKey(worktreeId, groupId)
  let resolve!: (created: boolean) => void
  let settled = false
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  const finish = (created: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    if (pendingEmptyGroupCreates.get(key) === promise) {
      pendingEmptyGroupCreates.delete(key)
    }
    resolve(created)
  }
  pendingEmptyGroupCreates.set(key, promise)
  let sent = false
  try {
    sent = sendLayoutApply(
      state,
      worktreeId,
      { type: 'createEmptyGroup', groupId, split: placed.split },
      {
        apply: () => finish(true),
        asToday: () => finish(false),
        refused: () => finish(false),
        drawn: true
      }
    )
  } finally {
    if (!sent) {
      finish(false)
    }
  }
}

export function sendEmptyGroupClosed(state: AppState, worktreeId: string, groupId: string): void {
  sendLayoutApply(state, worktreeId, { type: 'closeEmptyGroup', groupId }, DRAWN)
}
