import type { BotSharePhoneCredentialOutbox } from '../../../bots/team-share/bot-share-phone-credentials'
import { onSharedHostOneLinkTurnedOff } from '../../../bots/team-share/shared-host-one-link-switch'
import { onTeamSharingSwitched } from '../../../bots/team-share/team-sharing-switch'
import { peerViewEnded } from '../../../bots/team-share/teammate-peer-view-request'
import { botShareSeesChat } from '../../../bots/team-share/bot-share-chats'
import { teammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { ClientSockets } from './client-sockets'

/** Closes a teammate's sockets as soon as what let them in ends: their share, its role, sharing, or lanes. */
export class SharingCutoff {
  private stopFollowingSharing: (() => void) | null = null
  private stopFollowingRoles: (() => void) | null = null
  private stopFollowingLanes: (() => void) | null = null

  constructor(
    private readonly host: {
      sockets: Pick<ClientSockets, 'close' | 'closeLanes'>
      phoneCredentials: Pick<BotSharePhoneCredentialOutbox, 'drain' | 'stop'>
      runtime: OrcaRuntimeService
    }
  ) {}

  follow(): void {
    const { sockets, phoneCredentials, runtime } = this.host
    // A teammate's view of another's workspace ends with that share, as the owner's view does.
    runtime.parts.bots.onBotsWritten(() => {
      const bots = runtime.parts.bots.records.list()
      sockets.close((socket) => peerViewEnded(socket.device, bots))
      runtime.parts.bots.records.shareRoles.endSignIns()
    })
    // A role that gives more or less: their devices, phones too, connect again and read it afresh.
    this.stopFollowingRoles = runtime.parts.bots.records.shareRoles.onAccessChanged((people) => {
      people.forEach((person) => this.closeUnseenChats(person))
      sockets.close(({ device: { botShare } }) =>
        people.some(
          (person) => person.botId === botShare?.botId && person.accountId === botShare.accountId
        )
      )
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

  /** A new Member's tabs on other people's chats, opened while they saw them all. */
  private closeUnseenChats(person: { botId: string; accountId: string }): void {
    const { runtime } = this.host
    const { records } = runtime.parts.bots
    const bot = records.list().find(({ id }) => id === person.botId)
    if (!bot || records.shareRoles.accessOf(person) !== 'member') {
      return
    }
    const { personChatTabs } = runtime.parts.chats
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const list = personChatTabs.listOf(teammateTabListKey(person), home)
    if (list) {
      personChatTabs.closeUnseen(list, (sessionId) =>
        botShareSeesChat(runtime, { kind: 'bot-share', ...person, member: true }, sessionId)
      )
    }
  }

  stopFollowing(): void {
    this.stopFollowingSharing?.()
    this.stopFollowingRoles?.()
    this.stopFollowingLanes?.()
  }
}
