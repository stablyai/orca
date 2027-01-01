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

type EndedView = SharedBotHostView & { ownerLeft: BotOwnerLeft }

export class SharedBotOwnersLeft {
  private readonly heard = new Map<string, { left: BotOwnerLeft; endsAt: number }>()
  private readonly ended = new Map<string, EndedView>()

  constructor(
    private readonly now: () => number,
    private readonly store: Pick<SharedBotHostStore, 'list'>
  ) {}

  /** What a host's answer says of its owner: gone from the team, or not (back on it, or unsure). */
  hear(environmentId: string, method: string, response: RuntimeRpcResponse<unknown>): void {
    if (response.ok) {
      if (!isAnsweredWhilePaused(method)) {
        this.heard.delete(environmentId)
      }
      return
    }
    const paused = readBotTeamPausedRefusal(response.error.data)
    if (paused?.ownerLeft && this.isOfTeam(environmentId)) {
      const { endsInMs, ...left } = paused.ownerLeft
      this.heard.set(environmentId, { left, endsAt: this.now() + endsInMs })
    } else if (paused) {
      this.heard.delete(environmentId)
    }
  }

  private isOfTeam(environmentId: string): boolean {
    return this.store
      .list()
      .some((entry) => entry.environmentId === environmentId && isTeamShareId(entry.shareId))
  }

  /** The host is out of reach: unless the end was due, it may change its word unheard. */
  linkDropped(environmentId: string): void {
    if (!this.endedForIt(environmentId)) {
      this.heard.delete(environmentId)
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

  /** The ended agents still shown, but for one that is shared again. */
  views(listed: readonly SharedBotHostEntry[]): EndedView[] {
    return [...this.ended.values()].filter(
      ({ botId }) => !listed.some((entry) => entry.botId === botId)
    )
  }

  reasonOf(environmentId: string): BotOwnerLeft | undefined {
    return this.ended.get(environmentId)?.ownerLeft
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
    return heard && this.now() >= heard.endsAt - ENDS_EARLY_MS ? heard.left : undefined
  }
}
