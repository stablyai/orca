// The agents shared with this account, as its sharing switch (`teamSharingOn`) allows: off, nothing
// reads the cloud, lists a share or keeps a link up, and the kept shares stay on disk as they are.
import type { SharedBotHostsState } from '../../../shared/bots/shared-bot-hosts'
import type { Bot } from '../../../shared/bot-types'
import { sharedBotHostKey, type SharedBotHostEntry } from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'
import { SharedBotHosts, type SharedBotHostsDeps } from './shared-bot-hosts'
import { teamSharingForcedForRigs } from '../team-share/team-sharing-switch'

const SHARING_OFF: SharedBotHostsState = { hosts: [], sharing: false, requests: [] }

/** This computer's own agents, and its pairing key (null until loaded). */
export type OwnAgents = { bots: readonly Pick<Bot, 'id' | 'shares'>[]; hostKey: string | null }

/** Whether this computer surely runs the share's agent: a missing key on either side is not sure. */
function runsHere(own: OwnAgents, share: Pick<MineShare, 'shareId' | 'botId' | 'hostKey'>) {
  const bot = own.bots.find((entry) => entry.id === share.botId)
  return (
    share.hostKey === own.hostKey &&
    Boolean(bot?.shares?.some(({ shareId }) => shareId === share.shareId))
  )
}

export class SwitchedSharedBotHosts extends SharedBotHosts {
  private cleaned: Promise<void> | null = null

  constructor(
    deps: SharedBotHostsDeps,
    private readonly switchedOn: () => boolean,
    private readonly own: () => OwnAgents
  ) {
    super({ ...deps, runsHere: (share) => runsHere(own(), share) })
  }

  /** Loaded; where this computer's key is known by then, without a copy of an agent it runs. */
  override ready(): Promise<void> {
    return (this.cleaned ??= super.ready().then(() => {
      const copies = this.store
        .list()
        .filter((entry) => runsHere(this.own(), { ...entry, hostKey: sharedBotHostKey(entry) }))
      if (this.switchedOn()) {
        this.store.remove(new Set(copies.map((entry) => entry.shareId)))
      }
    }))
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
    return { ...state, sharing: teamSharingForcedForRigs() || (state.sharing ?? true) }
  }

  override listed(): SharedBotHostEntry[] {
    return this.switchedOn() ? super.listed() : []
  }
}
