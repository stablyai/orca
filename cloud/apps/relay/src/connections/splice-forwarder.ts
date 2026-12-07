import { RELAY_ADMISSION_BUDGETS } from '@orca-cloud/relay-contract/admission-budgets'
import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import type WebSocket from 'ws'
import type { RawData } from 'ws'
import { closeRelayWebSocket } from './relay-websocket-close.js'

type QueuedFrame = { data: RawData; binary: boolean; bytes: number }

// Minimum sustained drain floor while backpressured (512 kbps) to allow large single frames while evicting trickle links.
const SPLICE_MIN_DRAIN_BYTES_PER_SEC = 64 * 1024
const SPLICE_MIN_PROGRESS_BYTES = Math.ceil(
  (SPLICE_MIN_DRAIN_BYTES_PER_SEC * RELAY_ADMISSION_BUDGETS.spliceWedgedTimeoutMs) / 1000
)

export class ProcessQueuedByteBudget {
  private queued = 0

  reserve(bytes: number): boolean {
    if (this.queued + bytes > RELAY_ADMISSION_BUDGETS.maxProcessQueuedBytes) return false
    this.queued += bytes
    return true
  }

  release(bytes: number): void {
    this.queued = Math.max(0, this.queued - bytes)
  }

  current(): number {
    return this.queued
  }
}

function frameBytes(data: RawData): number {
  if (typeof data === 'string') return Buffer.byteLength(data)
  if (Array.isArray(data)) return data.reduce((total, part) => total + part.byteLength, 0)
  return data.byteLength
}

type SpliceTransportSocket = {
  pause(): void
  resume(): void
  setNoDelay(value: boolean): void
  once?(event: 'drain', listener: () => void): void
  off?(event: 'drain', listener: () => void): void
}

function transport(socket: WebSocket): SpliceTransportSocket | null {
  return (socket as WebSocket & { _socket?: SpliceTransportSocket })._socket ?? null
}

export type SpliceCloseInfo = { code: number; reason: string; trigger: string }

// Separate ws maxPayload errors so catalog-growth disconnects are visible.
function errorTrigger(side: 'client' | 'host', error: Error): string {
  return /max payload/i.test(error.message) ? `${side}-oversize-frame` : `${side}-error`
}

export function wireSplice(input: {
  client: WebSocket
  host: WebSocket
  budget: ProcessQueuedByteBudget
  onClose: () => void
  onForwardedBytes?: (bytes: number) => void
  onClosed?: (closeInfo: SpliceCloseInfo) => void
  dropLeadingClientFrame?: (data: RawData, binary: boolean) => boolean
  dropLeadingHostFrame?: (data: RawData, binary: boolean) => boolean
}): (code?: number, reason?: string) => void {
  let closed = false
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const cleanups: Array<() => void> = []

  const close = (
    code: number = RELAY_CLOSE_CODE.PEER_DROPPED,
    reason = 'peer connection dropped',
    trigger = 'external'
  ): void => {
    if (closed) return
    closed = true
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    for (const cleanup of cleanups) cleanup()
    closeRelayWebSocket(input.client, code, reason)
    closeRelayWebSocket(input.host, code, reason)
    input.onClosed?.({ code, reason, trigger })
    input.onClose()
  }

  let dropLeadingClientFrame = input.dropLeadingClientFrame
  let dropLeadingHostFrame = input.dropLeadingHostFrame

  const direction = (source: WebSocket, target: WebSocket, isClientSource: boolean): void => {
    const queue: (QueuedFrame | undefined)[] = []
    let queueHead = 0
    let queuedFrames = 0
    let queuedBytes = 0
    let wedgedSince: number | null = null
    let windowStartBuffered = 0
    let windowSentBytes = 0
    let drainPending = false
    let flushTimer: NodeJS.Timeout | null = null
    const targetSocket = transport(target)

    const clearPendingFlush = (): void => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        timers.delete(flushTimer)
        flushTimer = null
      }
      if (drainPending) {
        drainPending = false
        targetSocket?.off?.('drain', onDrain)
      }
    }

    const onDrain = (): void => {
      drainPending = false
      flush()
    }

    cleanups.push(() => {
      clearPendingFlush()
      input.budget.release(
        queuedBytes + queuedFrames * RELAY_ADMISSION_BUDGETS.queuedFrameOverheadBytes
      )
      queuedBytes = 0
      queuedFrames = 0
      queueHead = 0
      queue.length = 0
      wedgedSince = null
      windowStartBuffered = 0
      windowSentBytes = 0
      transport(source)?.resume()
    })

    const flush = (): void => {
      clearPendingFlush()
      if (closed) return
      if (target.readyState !== target.OPEN || source.readyState !== source.OPEN) {
        close(undefined, undefined, 'peer-gone')
        return
      }
      while (
        queuedFrames > 0 &&
        target.bufferedAmount <= RELAY_ADMISSION_BUDGETS.spliceLowWaterBytes
      ) {
        const frame = queue[queueHead]!
        queue[queueHead++] = undefined
        queuedFrames -= 1
        queuedBytes -= frame.bytes
        input.budget.release(frame.bytes + RELAY_ADMISSION_BUDGETS.queuedFrameOverheadBytes)
        target.send(frame.data, { binary: frame.binary })
        windowSentBytes += frame.bytes
      }
      if (queueHead >= 64 && queueHead * 2 >= queue.length) {
        queue.splice(0, queueHead)
        queueHead = 0
      }
      if (queuedFrames === 0) {
        queueHead = 0
        queue.length = 0
        wedgedSince = null
        windowStartBuffered = 0
        windowSentBytes = 0
        transport(source)?.resume()
        return
      }
      const now = Date.now()
      const currentBuffered = target.bufferedAmount
      const elapsedMs = now - wedgedSince!
      const drainedBytes = windowStartBuffered + windowSentBytes - currentBuffered
      // Reset the wedge window only once real drain meets the minimum rate floor.
      if (
        drainedBytes >= SPLICE_MIN_PROGRESS_BYTES &&
        drainedBytes * 1000 >= elapsedMs * SPLICE_MIN_DRAIN_BYTES_PER_SEC
      ) {
        wedgedSince = now
        windowStartBuffered = currentBuffered
        windowSentBytes = 0
      } else {
        const deadlineMs = Math.max(
          RELAY_ADMISSION_BUDGETS.spliceWedgedTimeoutMs,
          Math.ceil(((windowStartBuffered + windowSentBytes) * 1000) / SPLICE_MIN_DRAIN_BYTES_PER_SEC)
        )
        if (elapsedMs >= deadlineMs) {
          close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'wedged relay link', 'wedged')
          return
        }
      }
      if (targetSocket?.once && !drainPending) {
        drainPending = true
        targetSocket.once('drain', onDrain)
      }
      flushTimer = setTimeout(() => {
        if (flushTimer !== null) {
          timers.delete(flushTimer)
          flushTimer = null
        }
        flush()
      }, 25)
      timers.add(flushTimer)
    }

    source.on('message', (data, binary) => {
      if (closed) return
      if (isClientSource && dropLeadingClientFrame) {
        const shouldDrop = dropLeadingClientFrame
        dropLeadingClientFrame = undefined
        if (shouldDrop(data, binary)) {
          return
        }
      }
      if (!isClientSource && dropLeadingHostFrame) {
        const shouldDrop = dropLeadingHostFrame
        dropLeadingHostFrame = undefined
        if (shouldDrop(data, binary)) {
          return
        }
      }
      const bytes = frameBytes(data)
      if (
        queuedFrames === 0 &&
        target.readyState === target.OPEN &&
        target.bufferedAmount <= RELAY_ADMISSION_BUDGETS.spliceHighWaterBytes
      ) {
        target.send(data, { binary })
        input.onForwardedBytes?.(bytes)
        return
      }
      if (queuedFrames >= RELAY_ADMISSION_BUDGETS.spliceHardQueuedFrames) {
        close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay queue limit exceeded', 'queue-frame-limit')
        return
      }
      if (
        queuedBytes + bytes > RELAY_ADMISSION_BUDGETS.spliceHardQueuedBytes ||
        !input.budget.reserve(bytes + RELAY_ADMISSION_BUDGETS.queuedFrameOverheadBytes)
      ) {
        close(RELAY_CLOSE_CODE.LIMIT_EXCEEDED, 'relay queue limit exceeded', 'queue-limit')
        return
      }
      queue.push({ data, binary, bytes })
      queuedFrames += 1
      queuedBytes += bytes
      input.onForwardedBytes?.(bytes)
      if (wedgedSince === null) {
        wedgedSince = Date.now()
        windowStartBuffered = target.bufferedAmount
        windowSentBytes = 0
      }
      transport(source)?.pause()
      if (queuedFrames === 1) {
        flush()
      }
    })
  }

  transport(input.client)?.setNoDelay(true)
  transport(input.host)?.setNoDelay(true)
  direction(input.client, input.host, true)
  direction(input.host, input.client, false)
  input.client.once('close', () => close(undefined, undefined, 'client-closed'))
  input.host.once('close', () => close(undefined, undefined, 'host-closed'))
  input.client.once('error', (error) => close(undefined, undefined, errorTrigger('client', error)))
  input.host.once('error', (error) => close(undefined, undefined, errorTrigger('host', error)))
  return close
}
