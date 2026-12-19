import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { isOwnerFiled } from '../../../runtime/terminal/records/pty-audience'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import {
  openUsageLimitChats,
  usageLimitCutContinuable
} from './structured-agent-session-usage-limit-disposition'
import {
  sendUsageLimitContinue,
  type UsageLimitContinueSendCut as Cut
} from './structured-agent-session-usage-limit-send'
import {
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'

type Context = Pick<
  Parameters<typeof sendUsageLimitContinue>[0],
  'deps' | 'holds' | 'attempts' | 'cold'
> & {
  activeCut: (id: string, cut: HostUsageLimitCut | null) => HostUsageLimitCut | null
  available: (id: string) => boolean
  tick: () => Promise<void>
}
type Selection = {
  provider: string
  switchedAt: number
  current: () => boolean
  cutIds?: ReadonlySet<string>
  usable: (paneKey: string, source: string | null, model?: string) => boolean
}

export class SelectedAccountChats {
  private readonly pending = new Map<string, Selection>()
  constructor(private readonly context: Context) {}

  private open(provider: string) {
    const { store } = this.context.deps.host
    return openUsageLimitChats(store).filter((id) => store.getRecord(id)?.provider === provider)
  }

  retain(shown: ReadonlySet<string>) {
    for (const [id, selection] of this.pending) {
      if (!shown.has(id) || !selection.current()) {
        this.pending.delete(id)
      }
    }
  }

  async enqueue(selection: Selection) {
    for (const id of this.open(selection.provider)) {
      this.pending.set(id, selection)
    }
    await this.context.tick()
  }

  private row(id: string, read: HostUsageLimitCut, provider: string, switchedAt: number) {
    const { deps, holds, attempts, available } = this.context
    const { host, now } = deps
    const record = host.store.getRecord(id)
    if (
      !record ||
      record.provider !== provider ||
      !isOwnerFiled(record.location.workspaceId) ||
      read.switchOnly ||
      read.signedOut ||
      !read.turnEndedAt ||
      read.turnEndedAt > switchedAt ||
      !available(id)
    ) {
      return
    }
    const launch = usageLimitCutLaunch(record, read.fence, read.launchAccount)
    const cut = holds.withSwitchReset(id, read)
    const eligible =
      record.location.wslDistro === null &&
      record.providerHandleChain.length > 0 &&
      launch.route !== 'unknown' &&
      !attempts.get(id)?.unconfirmed &&
      usageLimitCutContinuable(host, id, cut, true) &&
      holds.movedAndDue(id, cut, now())
    return {
      id,
      paneKey: chatPaneKey(id),
      source: launch.accountId ?? null,
      workspaceId: record.location.workspaceId,
      title: record.conversationName,
      model: record.options?.model,
      group: undefined,
      cutId: JSON.stringify([id, attemptIdentity(read)]),
      eligible
    }
  }

  async list(provider: string, switchedAt: number, current: () => boolean) {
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
      const row = this.row(id, read, provider, switchedAt)
      if (row) {
        chats.push(row)
      }
    }
    return chats
  }

  // Unread chats stay pending until the normal bounded sweep reaches them.
  take(id: string, cut: HostUsageLimitCut | null) {
    const selection = this.pending.get(id)
    if (!selection) {
      return
    }
    const { provider, switchedAt, current, cutIds, usable } = selection
    const eligible = (key: string, read: HostUsageLimitCut): read is Cut => {
      const row = current() && this.row(key, read, provider, switchedAt)
      return (
        !!row &&
        row.eligible &&
        (!cutIds || cutIds.has(row.cutId)) &&
        usable(row.paneKey, row.source, row.model)
      )
    }
    if (!cut || !eligible(id, cut)) {
      this.pending.delete(id)
      return
    }
    return {
      id,
      cut,
      at: 0,
      send: async () => {
        if (this.pending.get(id) !== selection) {
          return
        }
        this.pending.delete(id)
        if (eligible(id, cut)) {
          await sendUsageLimitContinue({
            ...this.context,
            id,
            cut,
            eligible,
            selected: () => eligible(id, cut),
            switched: true
          })
        }
      }
    }
  }
}
