import { structuredAgentSessionMessageSendMutation } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  NATIVE_CHAT_TRANSIENT_NETWORK_CONTINUE_MESSAGE,
  NATIVE_CHAT_TRANSIENT_NETWORK_MAX_AGE_MS
} from '#shared/native-chat/transcript/continuation/native-chat-transient-network-cut'
import { getMainHttpClient } from '../../../network/http-client'
import type { HostNetworkCut } from '../../agent-session-journal/continuation/journal-sql-transient-network-cut'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import {
  cutPredatesProviderSwitch,
  isUsageLimitChatOpen,
  openUsageLimitChats,
  usageLimitAsleep
} from './structured-agent-session-usage-limit-disposition'

type Deps = Pick<UsageLimitContinueDeps, 'now' | 'agentBusy' | 'distroAsleep'> & {
  host: Pick<StructuredAgentSessionHost, 'deps' | 'send'>
  probeReachability?: (url: string) => Promise<boolean>
}

function endpoint(provider: string): string | null {
  switch (provider) {
    case 'antigravity':
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/'
    case 'codex':
      return 'https://api.openai.com/'
    case 'claude':
      return 'https://api.anthropic.com/'
    case 'grok':
      return 'https://api.x.ai/'
    default:
      return null
  }
}

async function probeReachability(url: string): Promise<boolean> {
  // Even a refusal proves the host's DNS, proxy and TLS route is working.
  const response = await getMainHttpClient().fetch(url, {
    method: 'HEAD',
    signal: AbortSignal.timeout(5000)
  })
  await response.body?.cancel()
  return true
}

export class StructuredAgentSessionTransientNetworkContinue {
  private readonly cuts = new Map<string, Promise<HostNetworkCut | null>>()
  private readonly backoff = new Map<string, { until: number; delay: number }>()
  private readonly subscriptions: (() => void)[] = []
  private readonly startedAt: number
  private timer?: ReturnType<typeof setTimeout>
  private dueAt = Infinity
  private disposed = false
  private sweeping = false

  constructor(private readonly deps: Deps) {
    this.startedAt = deps.now()
  }

  start(): void {
    const { journalDatabase, store, usageLimitAutoContinue } = this.deps.host.deps
    if (!usageLimitAutoContinue?.networkContinueEnabled) {
      return
    }
    this.subscriptions.push(
      journalDatabase.onSessionCommit(({ sessionId }) => {
        this.cuts.delete(sessionId)
        if (isUsageLimitChatOpen(store, sessionId)) {
          this.schedule()
        }
      }),
      store.onRecordsChanged((_, tabsChanged) => {
        if (tabsChanged) {
          this.schedule()
        }
      }),
      usageLimitAutoContinue.subscribe(() => this.schedule())
    )
    this.schedule()
  }

  private schedule(after = 15_000): void {
    const delay = Math.max(15_000, after)
    const dueAt = this.deps.now() + delay
    if (this.disposed || dueAt >= this.dueAt) {
      return
    }
    clearTimeout(this.timer)
    this.dueAt = dueAt
    this.timer = setTimeout(() => {
      this.dueAt = Infinity
      void this.tick()
    }, delay)
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.subscriptions.forEach((unsubscribe) => unsubscribe())
    this.cuts.clear()
  }

  private enabled(): boolean {
    return (
      !this.disposed &&
      this.deps.host.deps.usageLimitAutoContinue?.networkContinueEnabled?.() === true
    )
  }

  private available(id: string) {
    const { store, usageLimitAutoContinue, ephemeralSession } = this.deps.host.deps
    const record = store.getRecord(id)
    return this.enabled() &&
      record &&
      record.location.executionHostId === store.hostId &&
      isUsageLimitChatOpen(store, id) &&
      !ephemeralSession?.(id) &&
      !usageLimitAsleep(usageLimitAutoContinue, record) &&
      !this.deps.agentBusy?.(id)
      ? record
      : null
  }

  private async read(id: string): Promise<HostNetworkCut | null> {
    const db = this.deps.host.deps.journalDatabase
    if ((await db.ensureSessionEpoch(id)) === null) {
      return null
    }
    const result = await db.readers.point({
      sessionId: id,
      operation: { kind: 'transient-network-cut', now: this.deps.now() }
    })
    if (result.kind !== 'transient-network-cut') {
      throw new Error('Unexpected network cut response')
    }
    return result.cut
  }

  private async reachable(url: string): Promise<boolean> {
    const prior = this.backoff.get(url)
    if (prior && prior.until > this.deps.now()) {
      this.schedule(prior.until - this.deps.now())
      return false
    }
    if (await (this.deps.probeReachability ?? probeReachability)(url).catch(() => false)) {
      this.backoff.delete(url)
      return true
    }
    const delay = Math.min((prior?.delay ?? 15_000) * 2, 300_000)
    this.backoff.set(url, { delay, until: this.deps.now() + delay })
    this.schedule(delay)
    return false
  }

  private async attempt(
    id: string,
    sweep: { probes: Map<string, boolean>; remaining: number }
  ): Promise<void> {
    const record = this.available(id)
    if (!record) {
      if (this.deps.agentBusy?.(id)) {
        this.schedule(60_000)
      }
      return
    }
    const url = endpoint(record.provider)
    if (!url) {
      return
    }
    const pending =
      this.cuts.get(id) ??
      this.read(id).catch((error: unknown) => {
        this.cuts.delete(id)
        throw error
      })
    this.cuts.set(id, pending)
    const cut = await pending
    const now = this.deps.now()
    if (
      !cut ||
      cut.turnEndedAt < this.startedAt - 30 * 60_000 ||
      now - cut.turnEndedAt > NATIVE_CHAT_TRANSIENT_NETWORK_MAX_AGE_MS ||
      cutPredatesProviderSwitch(record, cut) ||
      this.deps.host.deps.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) ||
      this.cuts.get(id) !== pending
    ) {
      return
    }
    if (cut.retryAt !== undefined && cut.retryAt > now) {
      this.schedule(cut.retryAt - now)
      return
    }
    if (await this.deps.distroAsleep?.(id)) {
      this.schedule(300_000)
      return
    }
    const reachable = sweep.probes.get(url) ?? (await this.reachable(url))
    sweep.probes.set(url, reachable)
    const expectedRuntimeFence = record.lease.runtimeFence
    const current = () =>
      this.cuts.get(id) === pending &&
      this.available(id)?.lease.runtimeFence === expectedRuntimeFence &&
      !this.deps.host.deps.usageLimitAutoContinue?.isSupersededRun?.(id, cut.turnEndedAt) &&
      this.deps.now() - cut.turnEndedAt <= NATIVE_CHAT_TRANSIENT_NETWORK_MAX_AGE_MS
    if (!reachable) {
      return
    }
    if (!current()) {
      this.schedule()
      return
    }
    const mutation = structuredAgentSessionMessageSendMutation({
      sessionId: id,
      clientOperationId: cut.operationId,
      expectedRuntimeFence,
      failedTurnContinuationOfTurnItemId: cut.turnItemId,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: NATIVE_CHAT_TRANSIENT_NETWORK_CONTINUE_MESSAGE }]
      }
    })
    // Reserve before dispatch: the host may lose the acknowledgement.
    sweep.remaining--
    try {
      await this.deps.host.send(
        { callerKey: 'trusted-local:network-continue' },
        {
          ...mutation,
          continuation: true,
          admitting: () => {
            if (!current()) {
              throw new RestartContinuationSupersededError()
            }
          }
        }
      )
    } finally {
      // A refused or unconfirmed send must not monopolize the next sweep.
      if (this.cuts.get(id) === pending) {
        this.cuts.set(id, Promise.resolve(null))
      }
    }
  }

  async tick(): Promise<void> {
    const { store, logger } = this.deps.host.deps
    if (!this.enabled()) {
      return
    }
    if (this.sweeping || store.hasUnreconciledLease()) {
      this.schedule()
      return
    }
    this.sweeping = true
    try {
      const sweep = { probes: new Map<string, boolean>(), remaining: 2 }
      for (const id of this.cuts.keys()) {
        if (!isUsageLimitChatOpen(store, id)) {
          this.cuts.delete(id)
        }
      }
      for (const id of openUsageLimitChats(store)) {
        if (!this.enabled()) {
          break
        }
        if (sweep.remaining === 0) {
          this.schedule()
          break
        }
        try {
          await this.attempt(id, sweep)
        } catch (error) {
          if (!(error instanceof RestartContinuationSupersededError)) {
            this.schedule(300_000)
            logger.warn('Checking network continuation failed', {
              scope: 'network-continue',
              sessionId: id,
              error
            })
          }
        }
      }
    } finally {
      this.sweeping = false
    }
  }
}
