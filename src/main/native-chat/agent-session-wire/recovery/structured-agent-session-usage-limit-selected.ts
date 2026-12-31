import { claudeChatAccount } from '../../../claude/structured/launch/claude-chat-account'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { manualAccountMovesEnabled } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { agyRecordQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import { isOwnerFiled } from '../../../runtime/terminal/records/pty-audience'
import {
  usageLimitAttributionBindingHolds,
  usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'
import * as cuts from './structured-agent-session-usage-limit-disposition'
import * as send from './structured-agent-session-usage-limit-send'
import * as chain from './structured-agent-session-usage-limit-chain'

type Send = Parameters<typeof send.sendUsageLimitContinue>[0]
type Context = Pick<Send, 'deps' | 'holds' | 'attempts' | 'cold'> & {
  preview?: boolean
  activeCut: (id: string, cut: chain.HostUsageLimitCut | null) => chain.HostUsageLimitCut | null
  available: (id: string, cut: chain.HostUsageLimitCut, provider: string) => boolean
  tick: () => Promise<void>
  wake: (id: string) => void
}
type Selection = {
  assignment?: (id: string) => unknown[]
  provider: string
  switchedAt: number
  current: () => boolean
  cutIds?: ReadonlySet<string>
  settled?: (accepted: boolean) => void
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

  private drop(id: string, selection: Selection, accepted = false) {
    if (this.pending.get(id) === selection) {
      this.pending.delete(id)
      selection.settled?.(accepted)
    }
  }

  private add(id: string, selection: Selection) {
    const { store } = this.context.deps.host
    const open = cuts.isUsageLimitChatOpen(store, id)
    if (!open || store.getRecord(id)?.provider !== selection.provider) {
      return false
    }
    this.pending.get(id)?.settled?.(false)
    this.pending.set(id, selection)
    return true
  }

  /** Whether one chat's message was accepted; pending for as long as it can still be sent. */
  continueOne(id: string, selection: Selection) {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    if (this.add(id, { ...selection, settled: resolve })) {
      this.context.wake(id)
    } else {
      resolve(false)
    }
    return promise
  }

  retain(shown: ReadonlySet<string>) {
    for (const [id, selection] of this.pending) {
      if (!shown.has(id) || !selection.current()) {
        this.drop(id, selection)
      }
    }
  }

  async enqueue(selection: Selection) {
    const named = selection.cutIds && Array.from(selection.cutIds, (cut) => cut.split(':', 1)[0])
    for (const id of new Set(named ?? cuts.openUsageLimitChats(this.context.deps.host.store))) {
      this.add(id, selection)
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
      turnItemId: read.turnItemId,
      cutId: `${id}:${chain.attemptIdentity(read)}${owners?.length ? JSON.stringify(owners) : ''}`,
      eligible
    }
  }

  preview(provider: string) {
    if (provider !== 'claude' || !manualAccountMovesEnabled(provider)) {
      return this
    }
    const holds = new UsageLimitAccountHolds(this.context.deps.agentHasOpenWork)
    return new SelectedAccountChats({ ...this.context, holds, preview: true })
  }

  async stillStopped(id: string, turnItemId: string) {
    const { activeCut, cold, deps } = this.context
    const cut = activeCut(id, await cold.read(id, true, 'fresh'))
    return (
      !!cut &&
      cut.turnItemId === turnItemId &&
      cuts.usageLimitCutContinuable(deps.host, id, cut, true)
    )
  }

  async prepare(ids: string[]) {
    await this.context.cold.readUnread(ids)
    this.context.holds.beginPass(this.context.deps.now())
  }

  async list(
    provider: string,
    switchedAt: number,
    current: () => boolean,
    assignment?: Selection['assignment'],
    discovery?: { ids: string[]; reserved: Set<string>; auto: boolean }
  ) {
    const { deps, cold, activeCut, holds } = this.context
    const open = discovery?.ids ?? this.open(provider)
    if (!discovery) {
      await this.prepare(open)
    }
    const chats: NonNullable<ReturnType<SelectedAccountChats['row']>>[] = []
    for (const id of open) {
      if (!current()) {
        break
      }
      if (!deps.sessions.has(id) && !cold.has(id) && !(discovery && cold.isReady(id))) {
        discovery?.reserved.add(id)
        continue
      }
      const raw = await cold.readForSweep(id, !!discovery)
      if (discovery && raw === 'unreadable') {
        throw new Error('Cannot read the chat history')
      }
      const read = raw !== 'unreadable' && activeCut(id, raw)
      if (discovery && read) {
        discovery.reserved.add(id)
      }
      if (discovery?.auto || !read || !current()) {
        continue
      }
      const attribute = () => holds.attribute(id, deps.host, read, deps.now(), this.context.preview)
      await attribute()
      // Settings or the shell environment changed meanwhile, which says nothing about this chat.
      if (!holds.bindingHolds(id, deps.host, holds.attributionBinding(id))) {
        await attribute()
      }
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
    const finish = () => this.drop(id, selection)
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
          onAccepted: () => this.drop(id, selection, true),
          onTerminalFailure: finish,
          onResetGate
        })
    }
  }
}

export function selectedMoveTarget(
  host: UsageLimitContinueDeps['host']
): NonNullable<UsageLimitContinueDeps['moveTarget']> {
  return ({ record, provider, binding, cut }) => {
    if (!manualAccountMovesEnabled(provider) || record.location.wslDistro !== null) {
      return { kind: 'unchanged' }
    }
    const auto = host.usageLimitAutoContinue
    const adapter = auto?.automaticSwitchAdapters?.get(provider)
    const terminal = adapter?.terminal
    const id = record.sessionId
    if (!terminal || !adapter?.idle() || !usageLimitAttributionBindingHolds(id, host, binding)) {
      return { kind: 'wait' }
    }
    const accountId = terminal.hostAccount()
    const kept = provider === 'claude' ? claudeChatAccount(record) : undefined
    if (kept && kept.accountId !== accountId) {
      return { kind: 'unchanged' }
    }
    const revision = terminal.accountRevision?.()
    // Not the witness: starting Claude re-reads the shell environment, which moves it.
    const current = () => {
      const latest = host.store.getRecord(id)
      return (
        latest?.provider === provider &&
        latest.usageLimitContinueCancel?.turnItemId !== cut.turnItemId &&
        cuts.isUsageLimitChatOpen(host.store, id) &&
        adapter.idle() &&
        terminal.accountRevision?.() === revision &&
        terminal.hostAccount() === accountId
      )
    }
    return { kind: 'move', target: { accountId, current } }
  }
}
