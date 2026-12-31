import { agyRecordQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import { isOwnerFiled } from '../../../runtime/terminal/records/pty-audience'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import * as cuts from './structured-agent-session-usage-limit-disposition'
import * as send from './structured-agent-session-usage-limit-send'
import * as chain from './structured-agent-session-usage-limit-chain'

type Send = Parameters<typeof send.sendUsageLimitContinue>[0]
type Context = Pick<Send, 'deps' | 'holds' | 'attempts' | 'cold'> & {
  activeCut: (id: string, cut: chain.HostUsageLimitCut | null) => chain.HostUsageLimitCut | null
  available: (id: string, cut: chain.HostUsageLimitCut, provider: string) => boolean
  tick: () => Promise<void>
}
type Selection = {
  assignment?: (id: string) => unknown[]
  provider: string
  switchedAt: number
  current: () => boolean
  cutIds?: ReadonlySet<string>
  usable: (source: string | null, model?: string, group?: string) => boolean
}

export class SelectedAccountChats {
  private readonly pending = new Map<string, Selection>()
  constructor(private readonly context: Context) {}
  private open(provider: string) {
    const { store } = this.context.deps.host
    const ids = cuts.openUsageLimitChats(store)
    return ids.filter((id) => store.getRecord(id)?.provider === provider)
  }

  retain(shown: ReadonlySet<string>) {
    for (const [id, selection] of this.pending) {
      if (!shown.has(id) || !selection.current()) {
        this.pending.delete(id)
      }
    }
  }

  async enqueue(selection: Selection) {
    const ids =
      selection.cutIds && new Set(Array.from(selection.cutIds, (cut) => cut.split(':', 1)[0]))
    for (const id of this.open(selection.provider)) {
      if (!ids || ids.has(id)) {
        this.pending.set(id, selection)
      }
    }
    await this.context.tick()
  }

  private row(
    id: string,
    read: chain.HostUsageLimitCut,
    provider: string,
    switchedAt: number,
    assignment?: Selection['assignment']
  ) {
    const { deps, holds, attempts, available } = this.context
    const { host, now } = deps
    const record = host.store.getRecord(id)
    const attempt = attempts.get(id)
    if (
      !record ||
      record.provider !== provider ||
      !isOwnerFiled(record.location.workspaceId) ||
      read.switchOnly ||
      read.signedOut ||
      !read.turnEndedAt ||
      read.turnEndedAt > switchedAt ||
      (attempt && attempt.count >= 5 && attempt.identity === chain.attemptIdentity(read)) ||
      !available(id, read, provider)
    ) {
      return
    }
    const launch = usageLimitCutLaunch(record, read.fence, read.launchAccount)
    const cut = holds.withSwitchReset(id, read)
    const eligible =
      record.location.wslDistro === null &&
      record.providerHandleChain.length > 0 &&
      launch.route !== 'unknown' &&
      !attempt?.unconfirmed &&
      cuts.usageLimitCutContinuable(host, id, cut, true) &&
      holds.movedAndDue(id, cut, now())
    const owners = assignment?.(id)
    return {
      id,
      source: launch.accountId ?? null,
      workspaceId: record.location.workspaceId,
      title: record.conversationName,
      model: record.options?.model,
      group: record.options?.model ? undefined : agyRecordQuotaGroup(record) || undefined,
      cutId: `${id}:${chain.attemptIdentity(read)}${owners?.length ? JSON.stringify(owners) : ''}`,
      eligible
    }
  }

  async list(
    provider: string,
    switchedAt: number,
    current: () => boolean,
    assignment?: Selection['assignment']
  ) {
    const { deps, cold, activeCut, holds } = this.context
    const open = this.open(provider)
    await cold.readUnread(open)
    holds.beginPass(deps.now())
    const chats: NonNullable<ReturnType<SelectedAccountChats['row']>>[] = []
    for (const id of open) {
      if (!current()) {
        break
      }
      if (!deps.sessions.has(id) && !cold.has(id)) {
        continue
      }
      const raw = await cold.readForSweep(id)
      const read = raw !== 'unreadable' && activeCut(id, raw)
      if (!read || !current()) {
        continue
      }
      await holds.attribute(id, deps.host, read, deps.now())
      const row = this.row(id, read, provider, switchedAt, assignment)
      if (row) {
        chats.push(row)
      }
    }
    return chats
  }

  /** A restart drops a pick's request, and a chat closed at the pick never had one. */
  followsPick(id: string, cut: chain.HostUsageLimitCut): boolean {
    const { deps, holds } = this.context
    const { store, usageLimitAutoContinue: auto } = deps.host
    const provider = store.getRecord(id)?.provider
    return (
      provider !== undefined &&
      auto?.followsPickedAccount?.(provider) === true &&
      this.row(id, cut, provider, auto.manualSwitchAt?.(provider) ?? 0)?.eligible === true &&
      holds.readsRoom(id, deps.now())
    )
  }

  take(id: string, cut: chain.HostUsageLimitCut | null, onResetGate?: Send['onResetGate']) {
    const selection = this.pending.get(id)
    if (!selection) {
      return
    }
    const { provider, switchedAt, current, cutIds, usable } = selection
    const finish = () => {
      if (this.pending.get(id) === selection) {
        this.pending.delete(id)
      }
    }
    const eligible: Send['eligible'] = (key, read): read is send.UsageLimitContinueSendCut => {
      const row = current() && this.row(key, read, provider, switchedAt, selection.assignment)
      if (row && cutIds && !cutIds.has(row.cutId)) {
        finish()
        return false
      }
      return !!row && row.eligible && usable(row.source, row.model, row.group)
    }
    if (!cut || !eligible(id, cut)) {
      if (!cut || !current() || (this.context.attempts.get(id)?.count ?? 0) >= 5) {
        finish()
      }
      return
    }
    return {
      id,
      cut,
      at: this.context.attempts.get(id)?.at ?? 0,
      send: () =>
        send.sendUsageLimitContinue({
          ...this.context,
          id,
          cut,
          eligible,
          selected: () => this.pending.get(id) === selection && eligible(id, cut),
          switched: true,
          onAccepted: finish,
          onTerminalFailure: finish,
          onResetGate
        })
    }
  }
}
