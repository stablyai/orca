import { randomUUID } from 'node:crypto'
import {
  MAX_AGENT_STATUS_EVENT_BATCH_SIZE,
  type AgentStatusEventBatch,
  type AgentStatusEventRecord
} from '../../../shared/rpc-contract/events/agent-status-events'

const MAX_SUBSCRIPTIONS = 8
const MAX_SUBSCRIPTIONS_PER_CALLER = 4
const READ_TIMEOUT_MS = 20_000
const IDLE_LEASE_MS = 60_000

export type AgentStatusEventFilter = {
  workspace?: { key: string; connectionId: string | null }
  terminal?: string
}

type Subscription = {
  callerKey: string
  filter: AgentStatusEventFilter
  pending: AgentStatusEventRecord[]
  lease: NodeJS.Timeout
  wake?: () => void
}

export class AgentStatusSubscriptions {
  private readonly subscriptions = new Map<string, Subscription>()

  get hasListeners(): boolean {
    return this.subscriptions.size > 0
  }

  start(callerKey: string, filter: AgentStatusEventFilter): string {
    if (
      this.subscriptions.size >= MAX_SUBSCRIPTIONS ||
      [...this.subscriptions.values()].filter((entry) => entry.callerKey === callerKey).length >=
        MAX_SUBSCRIPTIONS_PER_CALLER
    ) {
      throw new Error(
        'Agent status subscription capacity reached. Retry after another reader stops.'
      )
    }
    const id = randomUUID()
    const lease = setTimeout(() => this.remove(id), IDLE_LEASE_MS).unref()
    this.subscriptions.set(id, { callerKey, filter, pending: [], lease })
    return id
  }

  publish(record: AgentStatusEventRecord, workspaceKey: string, connectionId: string | null): void {
    for (const [id, subscription] of this.subscriptions) {
      const { workspace, terminal } = subscription.filter
      if (
        (workspace &&
          (workspace.key !== workspaceKey || workspace.connectionId !== connectionId)) ||
        (terminal && terminal !== record.payload.terminalId)
      ) {
        continue
      }
      if (subscription.pending.length >= MAX_AGENT_STATUS_EVENT_BATCH_SIZE) {
        this.remove(id)
        continue
      }
      subscription.pending.push(record)
      subscription.wake?.()
    }
  }

  async read(callerKey: string, id: string, signal?: AbortSignal): Promise<AgentStatusEventBatch> {
    const subscription = this.subscriptions.get(id)
    if (!subscription || subscription.callerKey !== callerKey) {
      return { kind: 'lost' }
    }
    if (subscription.wake) {
      this.remove(id)
      return { kind: 'lost' }
    }
    if (signal?.aborted) {
      this.remove(id)
      return { kind: 'lost' }
    }
    subscription.lease.refresh()
    if (subscription.pending.length === 0) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', wake)
          resolve()
        }
        const timer = setTimeout(wake, READ_TIMEOUT_MS).unref()
        subscription.wake = wake
        signal?.addEventListener('abort', wake, { once: true })
      })
      delete subscription.wake
    }
    if (signal?.aborted) {
      this.remove(id)
      return { kind: 'lost' }
    }
    if (!this.subscriptions.has(id)) {
      return { kind: 'lost' }
    }
    subscription.lease.refresh()
    return { kind: 'events', events: subscription.pending.splice(0) }
  }

  stop(callerKey: string, id: string): void {
    if (this.subscriptions.get(id)?.callerKey === callerKey) {
      this.remove(id)
    }
  }

  clear(): void {
    for (const id of this.subscriptions.keys()) {
      this.remove(id)
    }
  }

  private remove(id: string): void {
    const subscription = this.subscriptions.get(id)
    if (!subscription) {
      return
    }
    this.subscriptions.delete(id)
    clearTimeout(subscription.lease)
    subscription.wake?.()
  }
}
