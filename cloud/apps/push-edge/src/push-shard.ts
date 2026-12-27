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
import { askGateway } from './gateway-link'
import { reportCounters, type ShardCounters } from './metrics'
import { PhoneLanes } from './phone-lanes'
import { ProviderCalls } from './provider-request'
import { SHARD_LOCATION } from './shard-directory'
import { ShardCommits } from './shard-commits'
import { ShardDevices } from './shard-devices'
import { ShardState, type ShardChange } from './shard-state'
import { ShardStorage } from './shard-storage'

const SNAPSHOT_MS = 60_000
const WATCHDOG_MS = 30_000
const REPORT_MS = 20_000
const GATEWAY_REPORT_TIMEOUT_MS = 3000
// Far more than 5 minutes of a busy shard's alerts, and well within its memory.
const MAX_QUEUED = 100_000

export type SendInput = {
  host: string
  registrationIds: string[]
  notification: PushNotification
  hints: (string | undefined)[]
}
export type SendAnswer =
  | { results: PushSendResult[] }
  // `unknown`: this shard was never offered the host.
  | { refused: 'unknown' | 'limited' | 'busy' }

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
  private order = 0
  private resumed = false
  private nextReportAt = 0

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
    const calls = new ProviderCalls((index, call) => {
      const relay = env.PROVIDER_RELAY.idFromName(`${ctx.id.name}/${index}`)
      return env.PROVIDER_RELAY.get(relay, { locationHint: SHARD_LOCATION }).call(call)
    })
    const sender = new AlertSender(env, this.devices, calls.post)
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
    if (!this.devices.knows(host)) {
      return { refused: 'unknown' }
    }
    if (!this.hosts.allow(host)) {
      return { refused: 'limited' }
    }
    if (this.state.queue.size >= MAX_QUEUED) {
      this.count('send_busy')
      return { refused: 'busy' }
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
    for (const { status } of results) {
      this.count(`send_${status}`)
    }
    this.lanes.start(
      results.filter(({ status }) => status === 'queued').map((result) => result.registrationId)
    )
    return { results }
  }

  async adoptHost(offer: EdgeHostOffer): Promise<void> {
    this.resume()
    this.devices.adopt(offer)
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
    this.devices.forgetOld()
    await this.report()
  }

  // The gateway's alerts on late and stopped delivery cover the edge through these counts.
  private async report(): Promise<void> {
    const counters = this.counters
    this.counters = {}
    reportCounters(this.env, this.ctx.id.name ?? 'unnamed', {
      ...counters,
      queued: this.state.queue.size
    })
    if (Object.keys(counters).length === 0) {
      return
    }
    try {
      await askGateway(this.env, 'counters', counters, GATEWAY_REPORT_TIMEOUT_MS)
    } catch {
      // Sent again with the next ones.
      for (const [name, value] of Object.entries(counters)) {
        this.count(name, value)
      }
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

  private count(name: string, delta = 1): void {
    this.counters[name] = (this.counters[name] ?? 0) + delta
    // Held open, because an idle shard leaves memory within seconds and its counts go with it.
    if (Date.now() >= this.nextReportAt) {
      this.nextReportAt = Date.now() + REPORT_MS
      this.ctx.waitUntil(scheduler.wait(REPORT_MS).then(() => this.report()))
    }
  }
}
