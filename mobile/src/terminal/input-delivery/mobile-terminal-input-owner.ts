import { getTerminalInputByteLength } from '#shared/terminal/input/terminal-input'
import { writeUnverifiable } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { TERMINAL_LIVE_INPUT_MAX_BYTES } from '../live-input/terminal-live-input'
import { TERMINAL_GESTURE_INPUT_MAX_PENDING_SEQUENCES } from '../session/input-controls/terminal-gesture-input-policy'
import {
  countTerminalScrollInputSequences,
  takeLastTerminalScrollSequences
} from '../pointer-input/terminal-gesture-input'

export type TerminalInputEnqueueOptions = {
  onAdmission?: (accepted: boolean) => void
  signal?: AbortSignal
  control?: boolean
  gestureDeadline?: number
  openCodeScroll?: boolean
  isCurrent?: () => boolean
  /** The question these bytes answer: the computer drops them once the terminal asks something else. */
  requireInteractivePrompt?: string
  /** When the finger behind these bytes came down. */
  pressedAt?: number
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
  kind: 'text' | 'control' | 'gesture' | 'paste' | 'scroll-up' | 'scroll-down'
  deadline?: number
  callers: Caller[]
}
export type Owner = {
  client: RpcClient
  handle: string
  epoch: string
  strict: boolean
  token: string | null
  clientId?: string
  seq: number
  pending: Batch[]
  active: Set<Batch>
  activePaste: number
  opening: boolean
  preparation?: AbortController
  failed: boolean
  canceled?: boolean
  latencyMs?: number
  baselineMs?: number
  lastScrollSentAt?: number
  scrollTimer?: ReturnType<typeof setTimeout>
}
export const refused = (terminal: string): RpcResponse => ({
  id: 'terminal-input-retired',
  ok: true,
  result: { send: { handle: terminal, accepted: false, bytesWritten: 0 } }
})
const LOST_REPLY_SETTLEMENT = writeUnverifiable('transport_settlement_lost', true)
export const unverifiable = (terminal: string): RpcResponse => ({
  id: 'terminal-input-unverifiable',
  ok: true,
  result: {
    send: {
      handle: terminal,
      accepted: false,
      bytesWritten: 0,
      writeSettlement: LOST_REPLY_SETTLEMENT
    }
  }
})
export const epoch = (client: RpcClient) =>
  `${client.getGeneration?.() ?? 0}:${client.getLastConnectedAt() ?? 0}`

export const isTerminalInputOwnerConnected = (owner: Owner): boolean =>
  owner.client.getState() === 'connected' && owner.epoch === epoch(owner.client)

export const isTerminalInputOwnerCurrent = (owner: Owner): boolean =>
  !owner.failed && isTerminalInputOwnerConnected(owner)

export const isTerminalInputBatchCurrent = (batch: Batch): boolean =>
  batch.callers.every(({ options }) => !options.signal?.aborted && options.isCurrent?.() !== false)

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
      Object.keys(input).every((key) =>
        [
          'terminal',
          'text',
          'enter',
          'client',
          'interactivePromptSeen',
          'screenQuestionSeen'
        ].includes(key)
      )
    ) &&
    tail.params.interactivePromptSeen === params.interactivePromptSeen &&
    tail.params.screenQuestionSeen === params.screenQuestionSeen &&
    tail.params.client?.id === params.client?.id &&
    tail.params.client?.type === params.client?.type &&
    getTerminalInputByteLength(tail.params.text ?? '') + bytes <= TERMINAL_LIVE_INPUT_MAX_BYTES
  )
}

export function isScrollInput(kind: Batch['kind']): boolean {
  return kind === 'scroll-up' || kind === 'scroll-down'
}

/** Latest scroll wins: removes queued scroll past its deadline or beyond the newest 32 reports, so a slow host never replays a finished swipe. */
export function dropStaleQueuedTerminalScroll(batch: Batch, now: number): Pick<Batch, 'callers'> {
  if (!isScrollInput(batch.kind)) {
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

function isIdle(owner: Owner): boolean {
  return !owner.active.size && !owner.pending.length && !owner.opening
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
    if (!isIdle(owner)) {
      return null
    }
    capable ||= owner.strict
    owners.delete(terminal)
    owner = undefined
  }
  // Capabilities can arrive after the first keystroke. Finish the legacy queue before upgrading.
  if (owner && !owner.strict && capable && isIdle(owner)) {
    owner.strict = true
  }
  if (!owner) {
    if (owners.size >= 64) {
      const idle = [...owners].find(([, entry]) => isIdle(entry))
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
      activePaste: 0,
      opening: false,
      failed: false
    }
    owners.set(terminal, owner)
  }
  return owner
}
