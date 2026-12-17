import { localSenderRole } from '../external-conversations/local-connector-admission'
import type { WeComCredentialStore } from './wecom-credential-store'
import type { WeComHostServiceDeps } from './wecom-host-service-types'
import { parseWeComConversationExternalId } from './wecom-message-text'
import { deliverWeComParts } from './wecom-parts'
import { jobId, advanceJob, expiredJob, reminderCommand, type WeComJob } from './wecom-reminders'
import type { WeComRoutedMessage } from './wecom-router'
import type { LiveBot } from './wecom-status'

export class WeComScheduledDelivery {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly running = new Set<string>()
  private readonly again = new Set<string>()
  private stopped = false

  constructor(
    private readonly store: WeComCredentialStore,
    private readonly live: ReadonlyMap<string, LiveBot>,
    private readonly deps: WeComHostServiceDeps
  ) {}

  async handle(routed: WeComRoutedMessage): Promise<boolean> {
    if (routed.body.msgtype !== 'text' || routed.body.quote) {
      return false
    }
    const now = (this.deps.now ?? Date.now)()
    const command = reminderCommand(routed, now)
    if (!command) {
      return false
    }
    const id = routed.credential.wecomBotId
    const node = this.live.get(id)
    if (!node || node.credential !== routed.credential) {
      return true
    }
    const content = await this.store.changeJobs(routed.credential, (jobs, receipts) => {
      if (/^\/reminders$/i.test(routed.text)) {
        return command(jobs)
      }
      const key = jobId(routed.externalId, JSON.stringify([routed.senderUserId, routed.msgid]))
      const prior = receipts.find((r) => r.id === key)
      if (prior) {
        return prior.result
      }
      while (receipts.length && receipts[0]!.at < now - 7 * 86400000) {
        receipts.shift()
      }
      if (receipts.length >= 1000) {
        receipts.shift()
      }
      const result = command(jobs)
      receipts.push({ id: key, at: now, result })
      return result
    })
    this.wake(id)
    await node.client.reply(routed.reqId, { msgtype: 'markdown', markdown: { content } })
    return true
  }

  async enqueue(node: LiveBot, job: WeComJob): Promise<void> {
    await this.store.changeJobs(node.credential, (jobs) => {
      if (jobs.length >= 100) {
        throw new Error('wecom_queue_full')
      }
      if (!jobs.some((entry) => entry.id === job.id)) {
        jobs.push(job)
      }
    })
    this.wake(node.credential.wecomBotId)
  }

  clear(id: string): void {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    this.again.delete(id)
  }
  stop(): void {
    this.stopped = true
    for (const id of this.timers.keys()) {
      this.clear(id)
    }
  }

  wake(id: string): void {
    this.clear(id)
    const node = this.live.get(id)
    if (!node || this.stopped || node.connectionState !== 'connected') {
      return
    }
    if (this.running.has(id)) {
      this.again.add(id)
      return
    }
    this.running.add(id)
    void this.next(node)
      .catch(() => 30000)
      .then((delay) => {
        this.running.delete(id)
        if (this.again.delete(id)) {
          this.wake(id)
          return
        }
        if (
          this.stopped ||
          delay === null ||
          this.live.get(id) !== node ||
          node.connectionState !== 'connected'
        ) {
          return
        }
        const timer = setTimeout(() => this.wake(id), Math.min(Math.max(delay, 100), 3600000))
        timer.unref?.()
        this.timers.set(id, timer)
      })
  }

  private async next(node: LiveBot): Promise<number | null> {
    const { credential } = node
    const id = credential.wecomBotId
    const current = await this.store.getBot(id)
    if (
      !current?.jobs?.length ||
      current.installationId !== credential.installationId ||
      current.ownerWecomUserId !== credential.ownerWecomUserId
    ) {
      return null
    }
    const readyAt = (j: WeComJob): number => Math.max(j.due, j.retryAfter ?? 0)
    const job = current.jobs.sort((a, b) => readyAt(a) - readyAt(b))[0]!
    const now = (this.deps.now ?? Date.now)()
    if (readyAt(job) > now) {
      return readyAt(job) - now
    }
    // A pending catalog flush temporarily hides the bot. Its absence is not revocation.
    const target = this.deps.getBots().find((bot) => bot.id === credential.botId)
    if (!target || target.paused) {
      return 60000
    }
    try {
      await this.deliver(node, job, now)
    } catch {
      await this.store.changeJobs(credential, (jobs) => {
        const failed = jobs.find((j) => j.id === job.id && j.due === job.due)
        if (failed) {
          failed.retryAfter = (this.deps.now ?? Date.now)() + 30000
        }
      })
    }
    return 0
  }

  private async deliver(node: LiveBot, job: WeComJob, now: number): Promise<void> {
    const { credential } = node
    const id = credential.wecomBotId
    const destination = parseWeComConversationExternalId(job.externalId)
    const target = () => this.deps.getBots().find((bot) => bot.id === credential.botId)
    const authorized = (): boolean => {
      const bot = target()
      if (
        !bot ||
        !credential.ownerWecomUserId ||
        destination?.wecomBotId !== id ||
        !localSenderRole(bot, 'wecom', id, credential.ownerWecomUserId, job.sender)
      ) {
        return false
      }
      if (destination.chatType === 'single' && destination.conversationId !== job.sender) {
        return false
      }
      return (
        !job.sessionId ||
        this.deps.seam?.()?.linkedChat({ source: 'wecom', externalId: job.externalId }, bot.id)
          ?.sessionId === job.sessionId
      )
    }
    if (job.sessionId && !this.deps.seam?.()) {
      throw new Error('wecom_seam_unavailable')
    }
    const allowed = authorized()
    if (destination && allowed && !expiredJob(job, now)) {
      await deliverWeComParts(
        job.text,
        job.acknowledged,
        async (content, index) => {
          const saved = await this.store.getBot(id)
          if (
            this.stopped ||
            this.live.get(id) !== node ||
            !authorized() ||
            target()?.paused ||
            node.connectionState !== 'connected' ||
            saved?.installationId !== credential.installationId ||
            !saved?.jobs?.some((j) => j.id === job.id && j.due === job.due)
          ) {
            throw new Error('wecom_job_stale')
          }
          await node.client.post(destination.conversationId, content)
          await this.store.changeJobs(credential, (jobs) => {
            const active = jobs.find((j) => j.id === job.id && j.due === job.due)
            if (active) {
              active.acknowledged = index + 1
            }
          })
        },
        () => {}
      )
    }
    await this.store.changeJobs(credential, (jobs) => {
      const index = jobs.findIndex((j) => j.id === job.id && j.due === job.due)
      if (index === -1) {
        return
      }
      const next = allowed ? advanceJob(job, (this.deps.now ?? Date.now)()) : null
      jobs.splice(index, 1, ...(next ? [next] : []))
    })
  }
}
