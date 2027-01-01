// Why a shared agent went away, where its host said so in time: its owner is no longer on the team that
// had it. A host can't be asked once its share has ended, so what it last said is kept here, for this
// run only. Anything less than certain reads as no longer shared, without a reason.
import {
  isTeamShareId,
  readBotTeamPausedRefusal,
  type BotOwnerLeft
} from '#shared/bots/sharing/bot-share-role'
import {
  sharedBotHostView,
  type SharedBotHostView
} from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isAnsweredWhilePaused } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { SharedBotHostEntry, SharedBotHostStore } from './shared-bot-host-store'
import { sharedBotCard } from './shared-bot-mine-apply'
import type { MineShare } from './shared-bot-pairing'

// What the refusal's way here may take off the end it named.
const ENDS_EARLY_MS = 30_000
// A host in reach says it about each minute: unheard for longer, the owner may be back on the team.
const HEARD_LATELY_MS = 10 * 60_000

type EndedView = SharedBotHostView & { ownerLeft: BotOwnerLeft }

export class SharedBotOwnersLeft {
  private readonly heard = new Map<string, { left: BotOwnerLeft; endsAt: number; at: number }>()
  private readonly ended = new Map<string, EndedView>()

  constructor(
    private readonly now: () => number,
    private readonly store: Pick<SharedBotHostStore, 'list'>
  ) {}

  /** What a host's answer says of its owner: gone from the team, or not (back on it, or
   *  unsure). True when that is news. */
  hear(environmentId: string, method: string, response: RuntimeRpcResponse<unknown>): boolean {
    if (response.ok) {
      return !isAnsweredWhilePaused(method) && this.heard.delete(environmentId)
    }
    const paused = readBotTeamPausedRefusal(response.error.data)
    if (paused?.ownerLeft && this.isOfTeam(environmentId)) {
      const { endsInMs, ...left } = paused.ownerLeft
      const known = this.heard.has(environmentId)
      const at = this.now()
      this.heard.set(environmentId, { left, endsAt: at + endsInMs, at })
      return !known
    }
    return paused !== null && this.heard.delete(environmentId)
  }

  /** What its host last said of a share that is still listed. */
  leaving(environmentId: string): { ownerLeaving?: BotOwnerLeft } {
    const heard = this.heard.get(environmentId)
    return heard ? { ownerLeaving: heard.left } : {}
  }

  private isOfTeam(environmentId: string): boolean {
    return this.store
      .list()
      .some((entry) => entry.environmentId === environmentId && isTeamShareId(entry.shareId))
  }

  /** The host is out of reach: unless the end was due, it may change its word unheard, so it has to say
   *  it again to be the reason. It closes links each minute meanwhile, so what is shown stays. */
  linkDropped(environmentId: string): void {
    const heard = this.heard.get(environmentId)
    if (heard && !this.endedForIt(environmentId)) {
      heard.endsAt = Infinity
    }
  }

  /** Before the share is dropped. One that ends early was ended by its owner, who needs no reason. */
  shareEnded(entry: SharedBotHostEntry, share: MineShare | undefined): void {
    const left = this.endedForIt(entry.environmentId)
    this.heard.delete(entry.environmentId)
    if (left) {
      const reach = { link: 'unpaired' as const, holds: false, held: [] }
      const view = sharedBotHostView(sharedBotCard(entry, share), reach)
      this.ended.set(entry.environmentId, { ...view, ownerLeft: left })
    }
  }

  /** An agent shared again is over its earlier end: should it end again, that has its own reason. */
  sharedAgain(shares: readonly Pick<MineShare, 'botId'>[]): void {
    for (const [environmentId, { botId }] of this.ended) {
      if (shares.some((share) => share.botId === botId)) {
        this.ended.delete(environmentId)
      }
    }
  }

  /** The ended agents still shown. */
  views(): EndedView[] {
    return [...this.ended.values()]
  }

  reasonOf(environmentId: string): BotOwnerLeft | undefined {
    return this.ended.get(environmentId)?.ownerLeft
  }

  /** Its place in the sidebar, for as long as it is shown; null when it isn't one shown. */
  place(environmentId: string, sidebarOrder: number): 'changed' | null {
    const view = this.ended.get(environmentId)
    if (!view) {
      return null
    }
    this.ended.set(environmentId, { ...view, sidebarOrder })
    return 'changed'
  }

  /** The user removed it here; false when it isn't one shown. */
  dismiss(environmentId: string): boolean {
    return this.ended.delete(environmentId)
  }

  clear(): void {
    this.heard.clear()
    this.ended.clear()
  }

  private endedForIt(environmentId: string): BotOwnerLeft | undefined {
    const heard = this.heard.get(environmentId)
    const now = this.now()
    return heard && now >= heard.endsAt - ENDS_EARLY_MS && now - heard.at <= HEARD_LATELY_MS
      ? heard.left
      : undefined
  }
}
