import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { Bot } from '#shared/bots/core/bot-record-schemas'
import type { PersistedMobileClientTabSelections } from '#shared/orca-profiles/persisted-state-types'
import type { BotShareDevices } from '../../../bots/team-share/bot-share-access'
import {
  isTeammateViewDevice,
  teammateOfViewDevice
} from '../../../bots/team-share/teammate-view-caller'
import {
  isTeammateTabList,
  tabOwnerOf,
  type TabOwner,
  type TabTeammate
} from '../../../bots/team-share/teammate-rules'
import {
  sessionTabListName,
  type ClientSessionTabSelectionStore,
  type SessionTabListName
} from '../../client/navigation/client-session-tab-selection'
import { tabOwnerOfDevice } from './person-workspace-target'

export type SessionTabListOwnersHost = {
  getStore(): RuntimeStore | null
  getBots(): readonly Bot[]
  getShareDevices(): BotShareDevices | null
  getSelections(): ClientSessionTabSelectionStore
}

/** Whose tab list a client reads and writes (teammate-rules.ts, rule 4). */
export class SessionTabListOwners {
  constructor(private readonly host: SessionTabListOwnersHost) {}

  /** Whose tab list a client reads and writes in a workspace. No client, or a client that is not a
   *  teammate's device, is the host's. */
  ownerOf(clientNavigationId: string | undefined, worktreeId: string): TabOwner {
    return tabOwnerOfDevice(worktreeId, this.teammateOf(clientNavigationId), this.host.getBots())
  }

  /** The teammate a client is a device of: their own device, or the owner's view of their workspace. */
  teammateOf(clientNavigationId: string | undefined): TabTeammate | null {
    return clientNavigationId
      ? (teammateOfViewDevice(clientNavigationId) ??
          this.host.getShareDevices()?.teammateOfDevice(clientNavigationId) ??
          null)
      : null
  }

  listNameOf(clientNavigationId: string | undefined, worktreeId: string): SessionTabListName {
    return sessionTabListName(this.ownerOf(clientNavigationId, worktreeId))
  }

  /** Reads the saved lists and devices' picks, and keeps both saved in their one field. */
  attach(persisted: PersistedMobileClientTabSelections | undefined): void {
    const selections = this.host.getSelections()
    if (persisted) {
      selections.hydrate(persisted)
    }
    selections.setPersistListener(() => this.persist())
    // Until the share devices load, a device in an agent's Home may be a teammate's: left alone.
    selections.setTabOwnerResolver((client, worktreeId) =>
      this.host.getShareDevices() || tabOwnerOf(worktreeId, null, this.host.getBots()) === 'shared'
        ? this.ownerOf(client, worktreeId)
        : null
    )
    // A view, or a teammate's device outside their own list, never follows another person's pick.
    selections.setListFollowerResolver(
      (client, worktreeId) =>
        !isTeammateViewDevice(client) &&
        (!this.host.getShareDevices()?.teammateOfDevice(client) ||
          isTeammateTabList(this.ownerOf(client, worktreeId)))
    )
  }

  private persist(): void {
    this.host
      .getStore()
      ?.parts?.mobileTabSelections?.setMobileClientTabSelections?.(
        this.host.getSelections().serialize()
      )
  }
}
