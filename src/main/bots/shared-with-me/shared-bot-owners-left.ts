// Why a shared agent can't be used for now, as its host last said: its owner is no longer on the team that
// has it. Said only of a share still listed: a host doesn't say why one ended.
import {
  isTeamShareId,
  readBotTeamPausedRefusal,
  type BotOwnerLeft
} from '#shared/bots/sharing/bot-share-role'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isAnsweredWhilePaused } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { SharedBotHostStore } from './shared-bot-host-store'

export class SharedBotOwnersLeft {
  private readonly heard = new Map<string, BotOwnerLeft>()

  constructor(private readonly store: Pick<SharedBotHostStore, 'list'>) {}

  /** What a host's answer says of its owner: gone from the team, or not (back on it, or
   *  unsure). True when that is news. */
  hear(environmentId: string, method: string, response: RuntimeRpcResponse<unknown>): boolean {
    if (response.ok) {
      return !isAnsweredWhilePaused(method) && this.heard.delete(environmentId)
    }
    const paused = readBotTeamPausedRefusal(response.error.data)
    if (paused?.ownerLeft && this.isOfTeam(environmentId)) {
      const known = this.heard.has(environmentId)
      this.heard.set(environmentId, paused.ownerLeft)
      return !known
    }
    return paused !== null && this.heard.delete(environmentId)
  }

  /** What its host last said of a share that is still listed. */
  leaving(environmentId: string): { ownerLeaving?: BotOwnerLeft } {
    const left = this.heard.get(environmentId)
    return left ? { ownerLeaving: left } : {}
  }

  private isOfTeam(environmentId: string): boolean {
    return this.store
      .list()
      .some((entry) => entry.environmentId === environmentId && isTeamShareId(entry.shareId))
  }

  /** Once the share has ended: accepted again, it starts without the old word. */
  forget(environmentId: string): void {
    this.heard.delete(environmentId)
  }

  clear(): void {
    this.heard.clear()
  }
}
