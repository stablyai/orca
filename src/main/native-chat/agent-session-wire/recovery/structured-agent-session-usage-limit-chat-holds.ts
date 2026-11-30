import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  isUsageLimitChatOpen,
  usageLimitCutDisposition,
  type UsageLimitCutDisposition
} from './structured-agent-session-usage-limit-disposition'

type Attempt = { identity: string; count: number; unconfirmed?: boolean }

export class UsageLimitChatHolds {
  private readonly watching = new Set<string>()
  private readonly listeners = new Set<(sessionId: string) => void>()

  constructor(
    private readonly deps: UsageLimitContinueDeps,
    private readonly cold: UsageLimitColdCuts,
    private readonly accounts: UsageLimitAccountHolds,
    private readonly attemptFor: (id: string) => Attempt | undefined
  ) {}

  onSettled = (listener: (sessionId: string) => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  settle = (id: string): void => {
    if (this.watching.delete(id)) {
      this.listeners.forEach((listener) => listener(id))
    }
  }

  settingsDisabled(): void {
    this.watching.forEach(this.settle)
  }

  clear(): void {
    this.watching.clear()
    this.listeners.clear()
  }

  seeCut(id: string, cut: HostUsageLimitCut | null): void {
    if (this.watching.has(id) && this.cutDisposition(id, cut) === 'ended') {
      this.settle(id)
    }
  }

  exact = async (id: string, turnItemId: string): Promise<UsageLimitCutDisposition> =>
    this.cutDisposition(id, await this.cold.read(id, true), turnItemId)

  /** Hold a resetless cut too, while a saved-account switch can still free it. */
  latest = async (id: string): Promise<UsageLimitCutDisposition> => {
    const { host, now } = this.deps
    if (!host.usageLimitAutoContinue?.isEnabled()) {
      return 'ended'
    }
    const read = await this.cold.readJournal(id, true)
    if (read) {
      await this.accounts.attribute(id, host, read, now())
    }
    const outcome = this.cutDisposition(id, read && this.accounts.withSwitchReset(id, read))
    if (outcome !== 'ended') {
      this.watching.add(id)
    }
    return outcome
  }

  private cutDisposition(
    id: string,
    cut: HostUsageLimitCut | null,
    turnItemId?: string
  ): UsageLimitCutDisposition {
    const { host, now } = this.deps
    const record = host.store.getRecord(id)
    const attempt = this.attemptFor(id)
    return usageLimitCutDisposition({
      cut,
      turnItemId: turnItemId ?? cut?.turnItemId ?? '',
      continuable:
        cut !== null &&
        host.usageLimitAutoContinue?.isEnabled() === true &&
        ((turnItemId === undefined && cut.resetsAt === undefined) ||
          this.accounts.schedulable(id, cut, now())) &&
        record?.location.executionHostId === host.store.hostId &&
        isUsageLimitChatOpen(host.store, id),
      cancel: record?.usageLimitContinueCancel,
      attempt: cut && attempt?.identity === switchFreeIdentity(cut) ? attempt : undefined
    })
  }
}
