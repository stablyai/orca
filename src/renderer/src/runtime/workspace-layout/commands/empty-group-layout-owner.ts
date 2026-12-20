// Layout-owner builds: an empty split group the window drew is main's too, so main's frames keep it.

import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { AppState } from '@/store/types'
import { newGroupSplitOf } from './layout-owner-new-group-split'
import { sendLayoutApply, sendToServerMain } from './layout-apply-send'

const DRAWN = { apply: () => {}, asToday: () => {}, drawn: true } as const
const MAX_ACKNOWLEDGED_OWNERS = 64

export type EmptyGroupCreationOutcome =
  | { created: false; ownerEnvironmentId: null }
  | { created: true; ownerEnvironmentId: string | null }

const pendingEmptyGroupCreates = new Map<string, Promise<EmptyGroupCreationOutcome>>()
const acknowledgedEmptyGroupOwners = new Map<string, string>()

function emptyGroupKey(worktreeId: string, groupId: string): string {
  return `${worktreeId}\0${groupId}`
}

function recordAcknowledgedEmptyGroupOwner(key: string, environmentId: string): void {
  if (acknowledgedEmptyGroupOwners.has(key)) {
    acknowledgedEmptyGroupOwners.delete(key)
  } else if (acknowledgedEmptyGroupOwners.size >= MAX_ACKNOWLEDGED_OWNERS) {
    const oldest = acknowledgedEmptyGroupOwners.keys().next().value
    if (oldest !== undefined) {
      acknowledgedEmptyGroupOwners.delete(oldest)
    }
  }
  acknowledgedEmptyGroupOwners.set(key, environmentId)
}

/** Resolves once an in-flight `createEmptyGroup` finishes (with the paired owner that applied it), or null if none is pending. */
export function pendingEmptyGroupCreation(
  worktreeId: string,
  groupId: string
): Promise<EmptyGroupCreationOutcome> | null {
  return pendingEmptyGroupCreates.get(emptyGroupKey(worktreeId, groupId)) ?? null
}

/** Paired runtime that acknowledged `createEmptyGroup` for this group, if still tracked. */
export function acknowledgedEmptyGroupOwner(worktreeId: string, groupId: string): string | null {
  return acknowledgedEmptyGroupOwners.get(emptyGroupKey(worktreeId, groupId)) ?? null
}

/** After the window drew `groupId` empty; the workspace's only group needs no main copy. */
export function sendEmptyGroupCreated(state: AppState, worktreeId: string, groupId: string): void {
  const placed = newGroupSplitOf(state, worktreeId, groupId, '')
  if (!placed) {
    return
  }
  const key = emptyGroupKey(worktreeId, groupId)
  let resolve!: (outcome: EmptyGroupCreationOutcome) => void
  let settled = false
  const promise = new Promise<EmptyGroupCreationOutcome>((done) => {
    resolve = done
  })
  const finish = (outcome: EmptyGroupCreationOutcome): void => {
    if (settled) {
      return
    }
    settled = true
    if (pendingEmptyGroupCreates.get(key) === promise) {
      pendingEmptyGroupCreates.delete(key)
    }
    if (outcome.created && outcome.ownerEnvironmentId) {
      recordAcknowledgedEmptyGroupOwner(key, outcome.ownerEnvironmentId)
    }
    resolve(outcome)
  }
  pendingEmptyGroupCreates.set(key, promise)
  let sent = false
  try {
    sent = sendLayoutApply(
      state,
      worktreeId,
      { type: 'createEmptyGroup', groupId, split: placed.split },
      {
        apply: (_result, origin) =>
          finish({
            created: true,
            ownerEnvironmentId: origin.routed ? origin.framesKey : null
          }),
        asToday: () => finish({ created: false, ownerEnvironmentId: null }),
        refused: () => finish({ created: false, ownerEnvironmentId: null }),
        drawn: true
      }
    )
  } finally {
    if (!sent) {
      finish({ created: false, ownerEnvironmentId: null })
    }
  }
}

/** Closes an empty split group on the exact paired runtime that acknowledged its creation. */
export function sendEmptyGroupClosedToOwner(
  state: AppState,
  ownerEnvironmentId: string,
  worktreeId: string,
  groupId: string
): void {
  acknowledgedEmptyGroupOwners.delete(emptyGroupKey(worktreeId, groupId))
  if (
    runtimeEnvironmentIdUnlessTwin(state, worktreeId) === ownerEnvironmentId &&
    sendLayoutApply(state, worktreeId, { type: 'closeEmptyGroup', groupId }, DRAWN)
  ) {
    return
  }
  sendToServerMain(ownerEnvironmentId, worktreeId, { type: 'closeEmptyGroup', groupId }, () => {})
}

export function sendEmptyGroupClosed(state: AppState, worktreeId: string, groupId: string): void {
  const key = emptyGroupKey(worktreeId, groupId)
  const acknowledgedOwner = acknowledgedEmptyGroupOwners.get(key)
  acknowledgedEmptyGroupOwners.delete(key)
  if (acknowledgedOwner) {
    sendEmptyGroupClosedToOwner(state, acknowledgedOwner, worktreeId, groupId)
    return
  }
  sendLayoutApply(state, worktreeId, { type: 'closeEmptyGroup', groupId }, DRAWN)
}

export function _resetEmptyGroupLayoutOwnerForTests(): void {
  pendingEmptyGroupCreates.clear()
  acknowledgedEmptyGroupOwners.clear()
}
