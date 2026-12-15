import { TERMINAL_ORDERED_INPUT_WINDOW } from '../../../../src/shared/terminal/input/terminal-ordered-input'
import { terminalInputSessionOpen } from '../host-operations/mobile-terminal-operations'
import { getTerminalInputByteLength } from '../../../../src/shared/terminal/input/terminal-input'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcSendParams } from '../../../../src/shared/rpc-contract/rpc-send-params'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { TERMINAL_LIVE_INPUT_MAX_BYTES } from '../live-input/terminal-live-input'
import { TERMINAL_GESTURE_INPUT_MAX_PENDING_SEQUENCES } from '../session/input-controls/terminal-gesture-input-policy'
import {
  countTerminalScrollInputSequences,
  takeLastTerminalScrollSequences
} from '../pointer-input/terminal-gesture-input'

export type NativeInputWrite = (queueCurrent: () => boolean) => Promise<boolean>

export type TerminalInputEnqueueOptions = {
  onAdmission?: (accepted: boolean) => void
  signal?: AbortSignal
  control?: boolean
  gestureDeadline?: number
  isCurrent?: () => boolean
  // Native owns the bytes. Run alone between settled batches without consuming a page sequence.
  nativeWrite?: NativeInputWrite
  // A guarded write may be dropped independently until it enters the transport.
  cancelIfStale?: () => boolean
}
export type Params = RpcSendParams<'terminal.send'>
export type Caller = {
  resolve: (reply: RpcResponse) => void
  bytes: number
  waiters: number
  resolveOnFinish?: boolean
  options: TerminalInputEnqueueOptions
  cleanup: () => void
  // The caller's own bytes in a merged batch, so stale scroll can leave without its neighbours.
  text?: string
}
export type Batch = {
  params: Params
  options?: SendRequestOptions
  kind: 'text' | 'control' | 'gesture' | 'paste'
  cancelIfStale?: () => boolean
  nativeWrite?: NativeInputWrite
  deadline?: number
  callers: Caller[]
}
export type Owner = {
  client: RpcClient
  handle: string
  epoch: string
  strict: boolean
  token: string | null
  seq: number
  pending: Batch[]
  active: Set<Batch>
  guarded?: boolean
  opening: boolean
  failed: boolean
}
export const refused = (terminal: string): RpcResponse => ({
  id: 'terminal-input-retired',
  ok: true,
  result: { send: { handle: terminal, accepted: false, bytesWritten: 0 } }
})
export const nativeInputAccepted: RpcResponse = {
  id: 'terminal-native-input',
  ok: true,
  result: { send: { accepted: true } }
}
export const cancelledInput = { ...refused(''), id: 'terminal-input-cancelled' }
export function retiredBatch(batch: Batch): boolean {
  return batch.callers.some(
    ({ options }) => options.signal?.aborted || options.isCurrent?.() === false
  )
}
export const epoch = (client: RpcClient) =>
  `${client.getGeneration?.() ?? 0}:${client.getLastConnectedAt() ?? 0}`

export function canStartInputBatch(owner: Owner, active: number): boolean {
  const next = owner.pending[0]
  if (
    !next ||
    owner.guarded ||
    active >= TERMINAL_ORDERED_INPUT_WINDOW ||
    (owner.strict && !owner.token)
  ) {
    return false
  }
  // Native sends use the host's unsequenced path, which refuses overlapping ordered writes.
  return owner.active.size < (owner.strict && !next.nativeWrite ? TERMINAL_ORDERED_INPUT_WINDOW : 1)
}

export function inputBatchKind(
  params: Params,
  enqueue: TerminalInputEnqueueOptions
): Batch['kind'] {
  if (enqueue.cancelIfStale || enqueue.nativeWrite) {
    return 'control'
  }
  if (enqueue.gestureDeadline !== undefined) {
    return 'gesture'
  }
  return enqueue.control || params.enter || params.interrupt ? 'control' : 'text'
}

export async function openTerminalInputSession(owner: Owner) {
  const client = owner.pending[0].params.client
  if (client?.type !== 'mobile') {
    return null
  }
  const reply = await terminalInputSessionOpen.request(
    owner.client,
    { terminal: owner.handle, client: { id: client.id, type: 'mobile' } },
    { failWhenDisconnected: true }
  )
  return terminalInputSessionOpen.interpret(reply)
}

export function canMergeTerminalInputBatch(
  tail: Batch | undefined,
  params: Params,
  options: SendRequestOptions | undefined,
  kind: Batch['kind'],
  bytes: number
): tail is Batch {
  return Boolean(
    tail &&
    options === tail.options &&
    !options?.beforeSend &&
    kind !== 'control' &&
    kind !== 'paste' &&
    tail.kind === kind &&
    [tail.params, params].every((input) =>
      Object.keys(input).every((key) => ['terminal', 'text', 'enter', 'client'].includes(key))
    ) &&
    tail.params.client?.id === params.client?.id &&
    tail.params.client?.type === params.client?.type &&
    getTerminalInputByteLength(tail.params.text ?? '') + bytes <= TERMINAL_LIVE_INPUT_MAX_BYTES
  )
}

/** Latest scroll wins: removes queued scroll past its deadline or beyond the newest 32 reports, so a slow host never replays a finished swipe. */
export function dropStaleQueuedTerminalScroll(batch: Batch, now: number): Pick<Batch, 'callers'> {
  if (batch.kind !== 'gesture') {
    return { callers: [] }
  }
  let budget = TERMINAL_GESTURE_INPUT_MAX_PENDING_SEQUENCES
  const kept: Caller[] = []
  const dropped: Caller[] = []
  let trimmed = false
  for (let index = batch.callers.length - 1; index >= 0; index--) {
    const caller = batch.callers[index]
    const deadline = caller.options.gestureDeadline ?? Infinity
    const scrollReports = countTerminalScrollInputSequences(caller.text ?? '') ?? 0
    if (scrollReports > 0 && (deadline < now || budget === 0)) {
      dropped.push(caller)
      continue
    }
    if (scrollReports > budget) {
      caller.text = takeLastTerminalScrollSequences(caller.text ?? '', budget)
      trimmed = true
    }
    budget -= Math.min(scrollReports, budget)
    kept.push(caller)
  }
  if (dropped.length > 0 || trimmed) {
    batch.callers = kept.toReversed()
    batch.params = { ...batch.params, text: batch.callers.map((caller) => caller.text).join('') }
  }
  return { callers: dropped }
}

export function acquireTerminalInputOwner(
  owners: Map<string, Owner>,
  client: RpcClient,
  terminal: string,
  capable: boolean,
  fail: (owner: Owner) => void
): Owner | null {
  let owner = owners.get(terminal)
  if (owner && owner.epoch !== epoch(client)) {
    fail(owner)
    owners.delete(terminal)
    owner = undefined
  }
  if (owner?.failed) {
    if (owner.active.size || owner.opening) {
      return null
    }
    capable = owner.strict
    owners.delete(terminal)
    owner = undefined
  }
  if (!owner) {
    if (owners.size >= 64) {
      const idle = [...owners].find(
        ([, entry]) => !entry.active.size && !entry.pending.length && !entry.opening
      )
      if (!idle) {
        return null
      }
      owners.delete(idle[0])
    }
    owner = {
      client,
      handle: terminal,
      epoch: epoch(client),
      strict: capable,
      token: null,
      seq: 0,
      pending: [],
      active: new Set(),
      opening: false,
      failed: false
    }
    owners.set(terminal, owner)
  }
  return owner
}
