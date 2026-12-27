import { DurableObject } from 'cloudflare:workers'
import type {
  EdgeDevice,
  EdgeHostOffer,
  EdgeReceiptQuery
} from '@orca-cloud/push-contract/edge-link-messages'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import type { PushNotification, PushSendResult } from '@orca-cloud/push-contract/send-messages'
import { ClientIpRateLimiter } from '../../push/src/http/client-ip-rate-limit'
import { acceptAlert } from './accept-alert'
import { AlertSender } from './alert-sender'
import type { Env } from './env'
import { reportCounters, type ShardCounters } from './metrics'
import { PhoneLanes } from './phone-lanes'
import { ShardCommits } from './shard-commits'
import { ShardDevices } from './shard-devices'
import { ShardState, type ShardChange } from './shard-state'
import { ShardStorage } from './shard-storage'

const SNAPSHOT_MS = 60_000
const WATCHDOG_MS = 30_000

export type SendInput = {
  host: string
  registrationIds: string[]
  notification: PushNotification
  hints: (string | undefined)[]
}
export type SendAnswer = { results: PushSendResult[] } | { limited: true }

// Accepts and delivers every alert for its share of the hosts. All state is in memory; storage is
// written before anything is answered or sent, and read only when the object starts.
export class PushShard extends DurableObject<Env> {
  private readonly state = new ShardState()
  private readonly storage: ShardStorage
  private readonly commits: ShardCommits
  private readonly devices: ShardDevices
  private readonly lanes: PhoneLanes
  private readonly hosts = new ClientIpRateLimiter({
    capacity: PUSH_LIMITS.authenticatedRequestsPerMinutePerHost
  })
  private readonly unsaved = new Set<string>()
  private counters: ShardCounters = {}
  private readonly startedAt = Date.now()
  private snapshotAt = Date.now()
  private reportedAt = Date.now()
  private order = 0
  private resumed = false

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.storage = new ShardStorage(ctx.storage)
    this.commits = new ShardCommits(
      (changes, devices) => this.save(changes, devices),
      () => {
        console.error(JSON.stringify({ event: 'orca_push_edge_commit_failed' }))
        ctx.abort('commit failed')
      }
    )
    this.devices = new ShardDevices(this.storage.load(this.state), (change) =>
      this.commits.addDevice(change)
    )
    const sender = new AlertSender(env, this.devices)
    this.lanes = new PhoneLanes({
      state: this.state,
      record: this.record,
      saved: async (id) => {
        if (this.unsaved.has(id)) {
          await this.commits.saved()
        }
      },
      send: (alert) => sender.send(alert),
      hold: (work) => ctx.waitUntil(work),
      count: (name) => this.count(`delivery_${name}`)
    })
    for (const alert of this.state.queue.values()) {
      this.order = Math.max(this.order, alert.order)
    }
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) {
        await ctx.storage.setAlarm(Date.now() + WATCHDOG_MS)
      }
    })
  }

  async send({ host, registrationIds, notification, hints }: SendInput): Promise<SendAnswer> {
    this.resume()
    if (!this.hosts.allow(host)) {
      return { limited: true }
    }
    const results = registrationIds.map((registrationId, index): PushSendResult => {
      const device = this.devices.owned(host, registrationId)
      if (!device) {
        return { registrationId, status: 'error' }
      }
      if (device.dead) {
        return { registrationId, status: 'dead' }
      }
      return acceptAlert(
        this.state,
        {
          host,
          registrationId,
          notification,
          hint: hints[index],
          now: Date.now(),
          order: ++this.order,
          isSending: (id) => this.lanes.isSending(id, registrationId)
        },
        this.record
      )
    })
    // Also covers a repeat of an alert that is still being saved for the first request.
    await this.commits.saved()
    for (const { registrationId, status } of results) {
      this.count(`send_${status}`)
      if (status === 'queued') {
        this.lanes.start(registrationId)
      }
    }
    return { results }
  }

  async adoptHost(offer: EdgeHostOffer): Promise<void> {
    this.resume()
    for (const device of offer.devices) {
      this.devices.put(offer.hostFingerprint, device)
    }
    this.count('host_adopted')
    await this.commits.saved()
  }

  async putDevice(host: string, device: EdgeDevice): Promise<void> {
    this.resume()
    this.devices.put(host, device)
    await this.commits.saved()
  }

  async deleteDevice(host: string, registrationId: string): Promise<void> {
    this.resume()
    this.devices.remove(host, registrationId)
    await this.commits.saved()
  }

  async covers({ receiptId, recipient, silent }: EdgeReceiptQuery): Promise<boolean> {
    const receipt = this.state.receipt(receiptId, Date.now())
    return (
      receipt?.recipient === recipient &&
      (silent || !receipt.silent) &&
      this.devices.isLive(receipt.registrationId)
    )
  }

  async status(): Promise<Record<string, number>> {
    const now = Date.now()
    let oldest = now
    for (const alert of this.state.queue.values()) {
      oldest = Math.min(oldest, alert.dueAt)
    }
    return {
      upMs: now - this.startedAt,
      queued: this.state.queue.size,
      oldestWaitMs: now - oldest,
      sending: this.lanes.active,
      events: this.state.events.size,
      devices: this.devices.size,
      rowsWritten: this.storage.rowsWritten,
      databaseBytes: this.ctx.storage.sql.databaseSize
    }
  }

  // Restarts a shard that died with alerts queued, and lanes that died with their request.
  override async alarm(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_MS)
    this.resumed = true
    this.lanes.startAll()
    if (Date.now() - this.reportedAt >= SNAPSHOT_MS) {
      this.reportedAt = Date.now()
      const counters = this.counters
      this.counters = {}
      reportCounters(this.env, this.ctx.id.name ?? 'unnamed', {
        ...counters,
        queued: this.state.queue.size
      })
    }
  }

  // Not in the constructor: work started there is frozen once the event that woke the shard ends.
  private resume(): void {
    if (!this.resumed) {
      this.resumed = true
      this.count('started')
      this.lanes.startAll()
    }
  }

  private readonly record = (change: ShardChange): void => {
    this.state.apply(change)
    if (change.t === 'queue') {
      this.unsaved.add(change.alert.id)
    }
    this.commits.add(change)
  }

  private async save(
    changes: ShardChange[],
    devices: Parameters<ShardStorage['commit']>[1]
  ): Promise<void> {
    this.storage.commit(changes, devices)
    // In the same step as the commit, while memory holds exactly what storage does.
    if (Date.now() - this.snapshotAt >= SNAPSHOT_MS || this.storage.snapshotOverdue) {
      this.storage.snapshot(this.state, Date.now())
      this.snapshotAt = Date.now()
    }
    await this.ctx.storage.sync()
    for (const change of changes) {
      if (change.t === 'queue') {
        this.unsaved.delete(change.alert.id)
      }
    }
  }

  private count(name: string): void {
    this.counters[name] = (this.counters[name] ?? 0) + 1
  }
}
