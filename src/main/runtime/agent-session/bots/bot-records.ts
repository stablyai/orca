import { CHAT_MOVE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import { CONNECTOR_CLOUD_BOT_OFFERS_FEATURE } from '#shared/connector-cloud-features'
import { teamSharingOn } from '../../../bots/team-share/team-sharing-switch'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { join } from 'node:path'
import { deleteAutomationsOfBot } from '../../../bots/automations/bot-automations-removal'
import { syncBotAutomationAgents } from '../../../bots/automations/bot-automation-agent-sync'
import { BotController, type BotControllerDependencies } from '../../../bots/core/bot-controller'
import { holdBotTools } from '../../../bots/tools/bot-tools-file'
import {
  botHomeFolder,
  botsRootFolder,
  localBotHomeFilesystem
} from '../../../bots/workspaces/bot-home'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { resolveOrcaServerSignIn } from '../../../orca-profiles/orca-server-sign-in-slot'
import { profileAccountUserId } from '../../../orca-profiles/profile-account-user-id'
import { outsideActiveRpcCall } from '../../rpc/callers/active-call'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'

/** The bots' saved records, whose changes also reach their home workspaces and automations. */
export function createBotRecords(
  { host, projects, commands }: RuntimeBotsDeps,
  parts: {
    written: BotControllerDependencies['notifyBotsWritten']
    leaveGroups: (botId: string, isGone?: () => boolean) => Promise<void>
    forget: (botId: string) => Promise<void>
    forgetLogins: (botId: string) => Promise<void>
    servedProfileId: () => string | null
    teamBotReports: BotControllerDependencies['teamBotReports']
  }
): BotController {
  const listAutomations = () => host.store?.listAutomations() ?? []
  const records = new BotController({
    getStore: () => host.store,
    notifyBotsWritten: parts.written,
    createFolderWorkspace: async (input) =>
      (await projects().projectGroups.createFolderWorkspace(input)).folderWorkspace,
    deleteFolderWorkspace: (id) =>
      projects().projectGroups.deleteFolderWorkspace(id, {
        discardUnsavedDrafts: true,
        allowBotHome: true
      }),
    deleteBotAutomations: (botId) =>
      // They go with the bot, whose own end is what a team's audit log is told.
      outsideActiveRpcCall(() =>
        deleteAutomationsOfBot(listAutomations(), botId, (id) => commands().automations.delete(id))
      ),
    botAgentChanged: (bot) =>
      void syncBotAutomationAgents(listAutomations(), bot, (entries) =>
        commands().automations.updateMany(entries)
      ).catch((error: unknown) => {
        console.warn("[bots] could not move the bot's automations to its new agent", error)
      }),
    writeMovedRecords: async (...args) => {
      const { movedRecordStores, writeMovedRecords } =
        await import('../../../bots/move/bot-move-records')
      const { requireInstalledStructuredHost } =
        await import('../../rpc/methods/structured-sessions/creation/structured-agent-session-gate')
      const { deps } = await requireInstalledStructuredHost({ runtime: host.service })
      const root = agentSessionAttachmentStoreRoot(deps.journalDatabase.stateDirectory)
      const written = await writeMovedRecords(movedRecordStores(host.service), ...args, root)
      return {
        ...written,
        live: () => {
          written.live()
          host.service.parts.events.notifyAutomationsChanged({ reason: 'definition' })
        }
      }
    },
    releaseHeldMail: (id) =>
      void import('../../../bots/chats/bot-paused-mail')
        .then(({ releaseHeldBotMail }) => releaseHeldBotMail(host.service, { id }))
        .catch((error: unknown) => console.warn('[bots] could not resume a bot that stays', error)),
    connectorCloud: () => host.service.parts.bots.getConnectorCloud(),
    sharingOn: teamSharingOn,
    hasTeam: () => host.service.parts.bots.botTeamEveryone?.ownTeam() != null,
    offersOwners: () => {
      const isHere =
        teamSharingOn() &&
        RUNTIME_CAPABILITIES.some((each: string) => each === CHAT_MOVE_RUNTIME_CAPABILITY)
      const features = host.service.parts.bots.getConnectorCloud()?.cloudFeatures()
      return isHere && (features?.has(CONNECTOR_CLOUD_BOT_OFFERS_FEATURE) ?? null)
    },
    selectTeam: async (orgId) => {
      const signIn = await resolveOrcaServerSignIn()
      if (signIn && signIn.status().orgId !== orgId) {
        await signIn.selectOrg(orgId)
      }
    },
    closeOldOwner: async (botId, old) => {
      await records.ownerOffers.forget(botId)
      await parts.forgetLogins(botId)
      const { closeForOldOwner } = await import('../../../bots/move/bot-old-owner-close')
      const { removeWebhookCallFiles } = await import('../../../webhooks/webhook-call-file')
      await closeForOldOwner(host.service, botId, old, removeWebhookCallFiles)
    },
    openMovedCards: async (botId) => {
      const { openMovedCards } = await import('../../../bots/move/bot-move-records')
      await openMovedCards(host.service.parts.bots.botItems, botId)
    },
    installArrivedChat: async (...args) => {
      const { installBotChat } = await import('../../rpc/methods/chat-move-install')
      await installBotChat({ runtime: host.service }, ...args)
    },
    unlockDepartedChats: async ({ moveId }) => {
      const { endBotChats } = await import('../../rpc/methods/chat-move')
      await endBotChats({ runtime: host.service }, moveId, 'cancelled')
    },
    changedInDepartingBot: async (move) => {
      const { changedInMovingBot } = await import('../../rpc/methods/bot-move-copy')
      return changedInMovingBot({ runtime: host.service }, move)
    },
    endDepartedChats: async ({ moveId, botId, taker }) => {
      const departed = () => {
        const row = host.store?.parts.bots.getBotOfferRow('botDeparture', botId)
        return row?.move.moveId === moveId ? row : undefined
      }
      await parts.leaveGroups(botId, () => departed() !== undefined)
      const { endBotChats } = await import('../../rpc/methods/chat-move')
      await endBotChats({ runtime: host.service }, moveId, 'arrived')
      await (departed() && records.ownerOffers.end(botId))
      const bot = taker && departed()?.bot
      if (bot) {
        // First, as it waits for the plugins that hold some of the logins.
        const { closeAccounts } = await import('../../../bots/move/bot-old-owner-close')
        await closeAccounts(host.service, bot)
        // One that came back meanwhile may have new ones.
        await (departed() && parts.forgetLogins(botId))
      }
    },
    forgetLogins: parts.forgetLogins,
    leaveBotGroups: (botId) => parts.leaveGroups(botId),
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(getProfileUserDataPath(), 'bot-slack-icons'),
    shareRolesFile: () => join(getProfileUserDataPath(), 'bot-share-roles.json'),
    teamBotReports: parts.teamBotReports,
    filesystem: localBotHomeFilesystem,
    accountUserId: () => {
      const profileId = parts.servedProfileId()
      return profileId ? profileAccountUserId(profileId, getProfileUserDataPath()) : null
    },
    forgetBot: parts.forget
  })
  holdBotTools((folder) =>
    records.list().some((bot) => records.oldOwners.of(bot.id) && botHomeFolder(bot) === folder)
  )
  return records
}
