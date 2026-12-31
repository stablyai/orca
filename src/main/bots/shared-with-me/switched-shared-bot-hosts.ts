// The agents shared with this account, as its sharing switch (`teamSharingOn`) allows: off, nothing
// reads the cloud, lists a share or keeps a link up, and the kept shares stay on disk as they are.
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { Bot } from '#shared/bot-types'
import { botInvitedShares } from '#shared/bots/sharing/bot-view-only-shares'
import { endSharedBotHostConnections } from './shared-bot-host-link'
import { sharedBotHostKey, type SharedBotHostEntry } from './shared-bot-host-store'
import { SharedBotHosts, type SharedBotHostsDeps } from './shared-bot-hosts'
import { teamSharingForcedForRigs } from '../team-share/team-sharing-switch'

const SHARING_OFF: SharedBotHostsState = { hosts: [], sharing: false, requests: [] }

/** This computer's own agents, and its pairing key (null until loaded). */
export type OwnAgents = {
  bots: readonly Pick<Bot, 'id' | 'shares' | 'viewOnlyShares'>[]
  hostKey: string | null
}

export class SwitchedSharedBotHosts extends SharedBotHosts {
  constructor(
    deps: SharedBotHostsDeps,
    private readonly switchedOn: () => boolean,
    private readonly own: () => OwnAgents
  ) {
    super(deps)
  }

  override start(before?: Promise<unknown>): void {
    if (this.switchedOn()) {
      super.start(before)
    }
  }

  override refresh(): Promise<void> {
    return this.switchedOn() ? super.refresh() : Promise.resolve()
  }

  /** On, the account's cloud takes shares (its switch says so) until it answers otherwise, so
   *  sharing shows at launch from the saved session, never late; a rig's forced switch, always. */
  override state(): SharedBotHostsState {
    if (!this.switchedOn()) {
      return SHARING_OFF
    }
    const state = super.state()
    const requests = state.requests?.filter((request) => !this.runsHere(request))
    return { ...state, requests, sharing: teamSharingForcedForRigs() || (state.sharing ?? true) }
  }

  override listed(among?: readonly SharedBotHostEntry[]): SharedBotHostEntry[] {
    return this.switchedOn() ? super.listed(among).filter((entry) => !this.runsHere(entry)) : []
  }

  /** Ends the connections to shares hidden only now, as once this computer's key is known. */
  endHiddenConnections(): void {
    const hidden = this.store.list().filter((entry) => this.runsHere(entry))
    hidden.forEach((entry) => endSharedBotHostConnections(entry.environmentId))
  }

  /** Whether this computer surely runs the share's agent, as when its owner shared it with their own
   *  account: it is kept but never shown. The key is the cloud's word, else the kept one. */
  private runsHere({ shareId, botId }: { shareId: string; botId: string }): boolean {
    const { bots, hostKey } = this.own()
    const kept = this.store.get(shareId)
    const listed = this.currentShares()?.get(shareId)
    return (
      hostKey === (listed ? listed.hostKey : kept && sharedBotHostKey(kept)) &&
      bots.some(
        (bot) => bot.id === botId && botInvitedShares(bot).some((own) => own.shareId === shareId)
      )
    )
  }
}
