import {
  revokeDeletedBotShareDevices,
  type BotShareDevices
} from '../bots/team-share/bot-share-access'
import type { PhoneAccountAccess } from '../phone-account-access/phone-account-access'
import type { BotInviteCloudCall } from '../bots/team-share/bot-invite-email'
import { OrcaRuntimeWithRepositoryCommands } from './construction/runtime-repository-command-state'

/** What sharing an agent with teammates needs of the runtime: their devices, the host key their held
 *  messages are sealed to, and this host's Orca Cloud calls for invites. */
export abstract class OrcaRuntimeWithBotTeamShare extends OrcaRuntimeWithRepositoryCommands {
  /** The RPC server's teammate devices of shared bots, set as it is made; null without one. */
  botShareDevices: BotShareDevices | null = null
  /** Phones opened by sign-in; null on a host without Orca Cloud. */
  phoneAccess: Pick<PhoneAccountAccess, 'renew' | 'phones' | 'teammates'> | null = null

  private readonly shareHostKeyListeners = new Set<() => void>()

  /** The RPC server loaded its pairing identity: held messages now have a key to be sealed to, which
   *  the connector's hello publishes (hostKey). */
  onBotShareHostKeyReady(listener: () => void): () => void {
    this.shareHostKeyListeners.add(listener)
    return () => this.shareHostKeyListeners.delete(listener)
  }

  notifyBotShareHostKeyReady(): void {
    for (const listener of this.shareHostKeyListeners) {
      listener()
    }
  }

  /** Ends each teammate's own workspace whose share of the agent is gone (`teammate-workspace-frame`). */
  abstract endUnsharedTeammateWorkspaces(opts?: { inventory?: boolean }): Promise<void>

  /** A deleted agent leaves no teammate workspace or device that reached it. */
  protected async forgetSharedBot(botId: string): Promise<void> {
    await this.endUnsharedTeammateWorkspaces()
    await revokeDeletedBotShareDevices(this.botShareDevices, botId)
  }

  /** This host's signed-in Orca Cloud calls, set where its connector installs (desktop, serve, orcad). */
  botCloudAuth: BotInviteCloudCall | null = null
}
