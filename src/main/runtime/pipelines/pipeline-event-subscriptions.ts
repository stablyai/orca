import { randomUUID } from 'node:crypto'
import {
  PIPELINE_EVENT_STREAM_VERSION as schemaVersion,
  type PipelineEventAck,
  type PipelineEventCursor,
  type PipelineEventPage,
  type PipelineEventStreamFrame,
  type PipelineEventsLost
} from '../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { samePipelineEventScope } from '../../../shared/pipelines/v2/pipeline-event-cursor'

const TAIL_INTERVAL_MS = 1000
const DELIVERY_DEADLINE_MS = 1000
const MAX_SUBSCRIPTIONS = 16
const MAX_UNACKNOWLEDGED = 16

type Subscribe = {
  cursor: PipelineEventCursor
  readPage: (
    cursor: PipelineEventCursor,
    limit: number
  ) => Promise<PipelineEventPage | PipelineEventsLost>
  onWake: (wake: () => void) => () => void
  principal: string
  signal: AbortSignal | undefined
  emit: (frame: PipelineEventStreamFrame) => void
}

export class PipelineEventSubscriptions {
  private readonly subscriptions = new Map<string, PipelineEventSubscription>()

  async follow(input: Subscribe): Promise<void> {
    if (this.subscriptions.size >= MAX_SUBSCRIPTIONS) {
      throw new Error('pipeline_stream_busy')
    }
    const subscription = new PipelineEventSubscription(input)
    this.subscriptions.set(subscription.id, subscription)
    try {
      await subscription.follow()
    } finally {
      this.subscriptions.delete(subscription.id)
    }
  }

  ack(frame: PipelineEventAck, principal: string): PipelineEventAck {
    const subscription = this.subscriptions.get(frame.subscriptionId)
    if (!subscription || subscription.principal !== principal) {
      throw new Error('pipeline_subscription_unavailable')
    }
    return subscription.ack(frame)
  }
}

class PipelineEventSubscription {
  readonly id = randomUUID()
  readonly principal: string
  private delivered: PipelineEventCursor
  private applied: PipelineEventCursor
  private ackDeadline = Infinity
  private wakePending = false
  private waiter: (() => void) | undefined

  constructor(private readonly input: Subscribe) {
    this.principal = input.principal
    this.delivered = this.applied = input.cursor
  }

  ack(frame: PipelineEventAck): PipelineEventAck {
    const cursor = frame.appliedCursor
    if (!samePipelineEventScope(cursor.scope, this.delivered.scope)) {
      throw new Error('pipeline_cursor_scope_mismatch')
    }
    if (cursor.sequence < this.input.cursor.sequence || cursor.sequence > this.delivered.sequence) {
      throw new Error('pipeline_cursor_invalid')
    }
    if (cursor.sequence > this.applied.sequence) {
      this.applied = cursor
      this.ackDeadline = this.unacknowledged ? performance.now() + DELIVERY_DEADLINE_MS : Infinity
      this.wake()
    }
    return { ...frame, appliedCursor: this.applied }
  }

  async follow(): Promise<void> {
    const { onWake, signal, emit } = this.input
    const unsubscribe = onWake(() => this.wake())
    const onAbort = () => this.wake()
    signal?.addEventListener('abort', onAbort, { once: true })
    let subscribed = false
    try {
      while (!signal?.aborted) {
        if (this.ackTimeLeft() <= 0) {
          emit(this.loss('slow_consumer'))
          return
        }
        const available = MAX_UNACKNOWLEDGED - this.unacknowledged
        if (available === 0) {
          await this.wait(TAIL_INTERVAL_MS)
          continue
        }
        const deadline = performance.now() + DELIVERY_DEADLINE_MS
        const page = await this.read(available, deadline)
        if (signal?.aborted) {
          return
        }
        if (!page || this.ackTimeLeft() <= 0) {
          emit(this.loss(this.ackTimeLeft() <= 0 ? 'slow_consumer' : 'tail_deadline'))
          return
        }
        if (page.type === 'events_lost') {
          emit(page)
          return
        }
        if (!subscribed) {
          emit({
            schemaVersion,
            type: 'subscribed',
            subscriptionId: this.id,
            acceptedCursor: this.delivered,
            watermark: page.watermark
          })
          subscribed = true
        }
        for (const event of page.events) {
          if (performance.now() >= deadline) {
            emit(this.loss('tail_deadline'))
            return
          }
          emit(event)
          if (!this.unacknowledged) {
            this.ackDeadline = performance.now() + DELIVERY_DEADLINE_MS
          }
          this.delivered = event.cursor
        }
        if (page.events.length === 0 && !this.unacknowledged) {
          emit({ schemaVersion, type: 'heartbeat', deliveredCursor: this.delivered })
        }
        if (
          this.delivered.sequence >= page.watermark.sequence ||
          this.unacknowledged === MAX_UNACKNOWLEDGED
        ) {
          await this.wait(TAIL_INTERVAL_MS)
        }
      }
    } finally {
      unsubscribe()
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private loss(reason: 'slow_consumer' | 'tail_deadline'): PipelineEventsLost {
    return {
      schemaVersion,
      type: 'events_lost',
      recovery: 'replay',
      reason,
      deliveredCursor: this.delivered
    }
  }

  private ackTimeLeft() {
    return this.ackDeadline - performance.now()
  }

  private get unacknowledged() {
    return this.delivered.sequence - this.applied.sequence
  }

  private wake() {
    this.wakePending = true
    this.waiter?.()
  }

  private async wait(interval: number) {
    if (!this.wakePending && !this.input.signal?.aborted) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => this.waiter?.(), Math.min(interval, this.ackTimeLeft()))
        this.waiter = () => {
          clearTimeout(timer)
          this.waiter = undefined
          resolve()
        }
      })
    }
    this.wakePending = false
  }

  private async read(available: number, deadline: number) {
    const { readPage, signal } = this.input
    let finish: () => void = () => {}
    const ended = new Promise<undefined>((resolve) => {
      finish = () => resolve(undefined)
    })
    const timeout = setTimeout(finish, deadline - performance.now())
    signal?.addEventListener('abort', finish, { once: true })
    try {
      const result = await Promise.race([readPage(this.delivered, available), ended])
      return performance.now() < deadline ? result : undefined
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', finish)
    }
  }
}
