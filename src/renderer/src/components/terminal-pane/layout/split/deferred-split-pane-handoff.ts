import {
  TerminalLaunchInputAttempt,
  type TerminalLaunchInputAttemptOwner
} from '../../pty-connection/startup/terminal-launch-input-attempt'
import type { PtyConnectionDeps } from '../../pty-connection/pty-connection-deps'

import { type PaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  PTY_PRECONNECT_INPUT_MAX_CODE_UNITS,
  PTY_PRECONNECT_INPUT_MAX_ENTRIES,
  splitAtWaitingPaste,
  type PtyPreconnectInputEntry
} from '../../pty-transport/input/pty-preconnect-input-buffer'

declare const deferredSplitPaneHandoffHandleBrand: unique symbol

export type DeferredSplitPaneHandoffHandle = {
  readonly [deferredSplitPaneHandoffHandleBrand]: true
}

export type ClaimedDeferredSplitPaneHandoff = {
  handle: DeferredSplitPaneHandoffHandle
  cwdPromise: Promise<string>
  preconnectInput: PtyPreconnectInputEntry[]
}

export const DEFERRED_SPLIT_PANE_HANDOFF_TTL_MS = 15_000
export const DEFERRED_SPLIT_PANE_HANDOFF_MAX_RECORDS = 64

type DeferredSplitPaneHandoffRecord = {
  inputAttempt: TerminalLaunchInputAttempt
  cwdPromise: Promise<string>
  expiresAtMs: number
  expiryTimer: ReturnType<typeof setTimeout>
  inputCodeUnits: number
  owner: DeferredSplitPaneHandoffHandle
  preconnectInput: PtyPreconnectInputEntry[]
}

const handoffs = new Map<PaneKey, DeferredSplitPaneHandoffRecord>()
let keyByHandle = new WeakMap<
  DeferredSplitPaneHandoffHandle,
  { key: PaneKey; inputAttempt: TerminalLaunchInputAttemptOwner }
>()

function createHandle(
  key: PaneKey,
  inputAttempt: TerminalLaunchInputAttempt
): DeferredSplitPaneHandoffHandle {
  const handle = {} as DeferredSplitPaneHandoffHandle
  keyByHandle.set(handle, { key, inputAttempt: inputAttempt.claim() })
  return handle
}

function getOwnedRecord(
  handle: DeferredSplitPaneHandoffHandle
): { key: PaneKey; record: DeferredSplitPaneHandoffRecord } | null {
  const key = keyByHandle.get(handle)?.key
  const record = key ? handoffs.get(key) : undefined
  if (!key || !record || record.owner !== handle) {
    return null
  }
  if (record.expiresAtMs <= Date.now()) {
    deleteHandoff(key, record)
    return null
  }
  return { key, record }
}

function deleteHandoff(
  key: PaneKey,
  expected?: DeferredSplitPaneHandoffRecord,
  revoke = false
): void {
  const record = handoffs.get(key)
  if (!record || (expected && record !== expected)) {
    return
  }
  if (revoke) {
    keyByHandle.get(record.owner)?.inputAttempt.release()
  }
  clearTimeout(record.expiryTimer)
  handoffs.delete(key)
}

function pruneExpiredHandoffs(nowMs: number): void {
  for (const [key, record] of handoffs) {
    if (record.expiresAtMs <= nowMs) {
      deleteHandoff(key, record)
    }
  }
}

export function beginDeferredSplitPaneHandoff(
  key: PaneKey,
  cwdPromise: Promise<string>
): DeferredSplitPaneHandoffHandle {
  const nowMs = Date.now()
  pruneExpiredHandoffs(nowMs)
  deleteHandoff(key, undefined, true)
  if (handoffs.size >= DEFERRED_SPLIT_PANE_HANDOFF_MAX_RECORDS) {
    const oldestKey = handoffs.keys().next().value
    if (oldestKey) {
      deleteHandoff(oldestKey)
    }
  }
  const inputAttempt = new TerminalLaunchInputAttempt()
  const owner = createHandle(key, inputAttempt)
  const record: DeferredSplitPaneHandoffRecord = {
    inputAttempt,
    cwdPromise,
    expiresAtMs: nowMs + DEFERRED_SPLIT_PANE_HANDOFF_TTL_MS,
    expiryTimer: setTimeout(() => {
      deleteHandoff(key, record)
    }, DEFERRED_SPLIT_PANE_HANDOFF_TTL_MS),
    inputCodeUnits: 0,
    owner,
    preconnectInput: []
  }
  record.expiryTimer.unref?.()
  handoffs.set(key, record)
  return owner
}

export function claimDeferredSplitPaneHandoff(
  key: PaneKey
): ClaimedDeferredSplitPaneHandoff | null {
  const record = handoffs.get(key)
  if (!record) {
    return null
  }
  if (record.expiresAtMs <= Date.now()) {
    deleteHandoff(key, record)
    return null
  }
  const owner = createHandle(key, record.inputAttempt)
  record.owner = owner
  const claimed = record.preconnectInput
  // The next mount's paste queue hands these over again if that mount goes away too.
  record.preconnectInput = splitAtWaitingPaste(claimed)[0]
  record.inputCodeUnits = record.preconnectInput.reduce((sum, { data }) => sum + data.length, 0)
  return {
    handle: owner,
    cwdPromise: record.cwdPromise,
    preconnectInput: claimed.map((input) => ({ ...input }))
  }
}

/** False when the pane's next mount would miss this input. */
export function appendDeferredSplitPaneInput(
  handle: DeferredSplitPaneHandoffHandle,
  input: PtyPreconnectInputEntry
): boolean {
  const owned = getOwnedRecord(handle)
  if (!owned) {
    return true
  }
  if (
    owned.record.preconnectInput.length >= PTY_PRECONNECT_INPUT_MAX_ENTRIES ||
    input.data.length > PTY_PRECONNECT_INPUT_MAX_CODE_UNITS - owned.record.inputCodeUnits
  ) {
    return false
  }
  owned.record.preconnectInput.push({ ...input })
  owned.record.inputCodeUnits += input.data.length
  return true
}

function discardDeferredSplitPaneInput(handle: DeferredSplitPaneHandoffHandle): void {
  const owned = getOwnedRecord(handle)
  if (owned) {
    owned.record.preconnectInput.length = 0
    owned.record.inputCodeUnits = 0
  }
}

export function releaseDeferredSplitPaneHandoff(handle: DeferredSplitPaneHandoffHandle): void {
  keyByHandle.get(handle)?.inputAttempt.release()
  const owned = getOwnedRecord(handle)
  if (owned) {
    owned.record.owner = createHandle(owned.key, owned.record.inputAttempt)
  }
}

export function clearDeferredSplitPaneHandoff(handle: DeferredSplitPaneHandoffHandle): void {
  const owned = getOwnedRecord(handle)
  if (owned) {
    deleteHandoff(owned.key, owned.record)
  }
}

/** Drops a stale record when a restored pane already has an authoritative PTY. */
export function discardDeferredSplitPaneHandoffForKey(key: PaneKey): void {
  deleteHandoff(key, undefined, true)
}

export function discardDeferredSplitPaneHandoffsForTab(tabId: string): void {
  for (const [key, record] of handoffs) {
    if (parsePaneKey(key)?.tabId === tabId) {
      deleteHandoff(key, record, true)
    }
  }
}

/** Transfer the launch observation even when no input payload was retained. */
export function deferredSplitPaneConnectionInput(
  handle: DeferredSplitPaneHandoffHandle,
  preconnectInput: readonly PtyPreconnectInputEntry[] = []
): Pick<
  PtyConnectionDeps,
  'launchInputAttempt' | 'preconnectInput' | 'onPreconnectInput' | 'onDiscardPreconnectInput'
> {
  return {
    launchInputAttempt: keyByHandle.get(handle)?.inputAttempt,
    ...(preconnectInput.length ? { preconnectInput } : {}),
    onPreconnectInput: (input) => appendDeferredSplitPaneInput(handle, input),
    onDiscardPreconnectInput: () => discardDeferredSplitPaneInput(handle)
  }
}
