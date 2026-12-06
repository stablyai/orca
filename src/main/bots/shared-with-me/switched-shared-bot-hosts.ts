// The agents shared with this account, as its sharing switch (`teamSharingOn`) allows: off, nothing
// reads the cloud, lists a share or keeps a link up, and the kept shares stay on disk as they are.
import type { SharedBotHostsState } from '../../../shared/bots/shared-bot-hosts'
import type { SharedBotHostEntry } from './shared-bot-host-store'
import { SharedBotHosts, type SharedBotHostsDeps } from './shared-bot-hosts'
import { teamSharingForcedForRigs } from '../team-share/team-sharing-switch'

const SHARING_OFF: SharedBotHostsState = { hosts: [], sharing: false, requests: [] }

export class SwitchedSharedBotHosts extends SharedBotHosts {
  constructor(
    deps: SharedBotHostsDeps,
    private readonly switchedOn: () => boolean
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

  override reconcilePairedHostKeys(previousPairedHostKeys?: ReadonlySet<string>): Promise<void> {
    return this.switchedOn()
      ? super.reconcilePairedHostKeys(previousPairedHostKeys)
      : Promise.resolve()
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

  override active(): SharedBotHostEntry[] {
    return this.switchedOn() ? super.active() : []
  }

  override listed(): SharedBotHostEntry[] {
    return this.switchedOn() ? super.listed() : []
  }
}
