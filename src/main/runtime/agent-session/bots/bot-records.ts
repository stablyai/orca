import { join } from 'node:path'
import { deleteAutomationsOfBot } from '../../../bots/automations/bot-automations-removal'
import { syncBotAutomationAgents } from '../../../bots/automations/bot-automation-agent-sync'
import { botHasExternalAutomations } from '#shared/bots/permissions/bot-external-reach-policy'
import { BotController, type BotControllerDependencies } from '../../../bots/core/bot-controller'
import { botsRootFolder, localBotHomeFilesystem } from '../../../bots/workspaces/bot-home'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { profileAccountUserId } from '../../../orca-profiles/profile-account-user-id'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'

/** The bots' saved records, whose changes also reach their home workspaces and automations. */
export function createBotRecords(
  { host, projects, commands }: RuntimeBotsDeps,
  parts: {
    written: BotControllerDependencies['notifyBotsWritten']
    leaveGroups: (botId: string) => Promise<void>
    forget: (botId: string) => Promise<void>
    forgetLogins: (botId: string) => Promise<void>
    imessageBotId: () => string | null
    permissionChanged: (botId: string) => void
    servedProfileId: () => string | null
  }
): BotController {
  const listAutomations = () => host.store?.listAutomations() ?? []
  return new BotController({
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
      deleteAutomationsOfBot(listAutomations(), botId, (id) => commands().automations.delete(id)),
    botAgentChanged: (bot) =>
      void syncBotAutomationAgents(listAutomations(), bot, (entries) =>
        commands().automations.updateMany(entries)
      ).catch((error: unknown) => {
        console.warn("[bots] could not move the bot's automations to its new agent", error)
      }),
    botPermissionChanged: (bot) => parts.permissionChanged(bot.id),
    externalReachContext: (botId) => ({
      hasExternalAutomations: botHasExternalAutomations(botId, listAutomations()),
      imessageConnected: parts.imessageBotId() === botId
    }),
    forgetLogins: parts.forgetLogins,
    leaveBotGroups: parts.leaveGroups,
    botsRoot: () => botsRootFolder(),
    slackIconsRoot: () => join(getProfileUserDataPath(), 'bot-slack-icons'),
    shareRolesFile: () => join(getProfileUserDataPath(), 'bot-share-roles.json'),
    filesystem: localBotHomeFilesystem,
    accountUserId: () => {
      const profileId = parts.servedProfileId()
      return profileId ? profileAccountUserId(profileId, getProfileUserDataPath()) : null
    },
    forgetBot: parts.forget
  })
}
