import type { BotSharePhoneCredentialOutbox } from '../../../bots/team-share/bot-share-phone-credentials'
import { onSharedHostOneLinkTurnedOff } from '../../../bots/team-share/shared-host-one-link-switch'
import { onTeamSharingSwitched } from '../../../bots/team-share/team-sharing-switch'
import { endChatSharesOfFormerTeammates } from '../../../bots/team-share/bot-chat-share-changes'
import { peerViewEnded } from '../../../bots/team-share/teammate-peer-view-request'
import { teammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { ClientSockets } from './client-sockets'

/** Closes a teammate's sockets as soon as what let them in ends: their share, its role, a chat shared
 *  with them, sharing, or lanes. */
export class SharingCutoff {
  private stopFollowingSharing: (() => void) | null = null
  private stopFollowingRoles: (() => void) | null = null
  private stopFollowingLanes: (() => void) | null = null
  private stopFollowingChats: (() => void) | null = null

  constructor(
    private readonly host: {
      sockets: Pick<ClientSockets, 'close' | 'closeLanes'>
      phoneCredentials: Pick<BotSharePhoneCredentialOutbox, 'drain' | 'stop'>
      runtime: OrcaRuntimeService
    }
  ) {}

  follow(): void {
    const { sockets, phoneCredentials, runtime } = this.host
    const endChats = () =>
      void endChatSharesOfFormerTeammates(runtime).catch((error: unknown) =>
        console.warn('[bots] could not end the sharing of a former teammate’s chats', error)
      )
    // A teammate's view of another's workspace ends with that share, as the owner's view does.
    runtime.parts.bots.onBotsWritten(() => {
      const bots = runtime.parts.bots.records.list()
      sockets.close((socket) => peerViewEnded(socket.device, bots))
      runtime.parts.bots.records.shareRoles.endSignIns()
      endChats()
    })
    // A role that gives more or less: their devices, phones too, connect again and read it afresh.
    const { shareRoles } = runtime.parts.bots.records
    this.stopFollowingRoles = shareRoles.onAccessChanged((people) => {
      this.readAfresh(people)
      endChats()
    })
    // Only a Member sees more or less by it. One who lost a chat connects again, which ends its streams.
    this.stopFollowingChats = runtime.parts.bots.onChatSharesChanged(({ botId, gained, lost }) => {
      const members = (accountIds: readonly string[]) =>
        accountIds
          .map((accountId) => ({ botId, accountId }))
          .filter((person) => shareRoles.accessOf(person) === 'member')
      members(gained).forEach((person) => this.touchTabList(person))
      this.readAfresh(members(lost))
    })
    // Sharing off: every teammate's socket closes at once; their devices stay stored for when it's back.
    this.stopFollowingSharing = onTeamSharingSwitched((on) => {
      if (on) {
        void phoneCredentials.drain()
      } else {
        phoneCredentials.stop()
        sockets.close(
          (socket) =>
            socket.device.botShare !== undefined || socket.device.teammateView !== undefined
        )
      }
    })
    this.stopFollowingLanes = onSharedHostOneLinkTurnedOff(() => sockets.closeLanes())
  }

  private readAfresh(people: readonly { botId: string; accountId: string }[]): void {
    people.forEach((person) => this.touchTabList(person))
    this.host.sockets.close(({ device: { botShare } }) =>
      people.some(
        (person) => person.botId === botShare?.botId && person.accountId === botShare.accountId
      )
    )
  }

  /** A Member is shown fewer of their tabs than an Admin, and apps drop a list at a version they have. */
  private touchTabList({ botId, accountId }: { botId: string; accountId: string }): void {
    const { bots, tabs } = this.host.runtime.parts
    const bot = bots.records.list().find(({ id }) => id === botId)
    if (bot) {
      tabs.touchSessionTabList({
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        holder: teammateTabListKey({ botId, accountId })
      })
    }
  }

  stopFollowing(): void {
    this.stopFollowingSharing?.()
    this.stopFollowingRoles?.()
    this.stopFollowingLanes?.()
    this.stopFollowingChats?.()
  }
}
