import { SHARE_SCOPED } from '../../../../shared/bots/bot-share-rpc-methods'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { defineMethod } from '../core'
import { itemsSeenForViewer, itemsViewerOf } from './bots-items-owner-person'
import { listedBotsFacts, listedNeedsYouFacts, needsLegacyBotCounts } from './bots-list-facts'
import { normalizeBotFolderMirror } from '../../../../shared/bots/bot-folder-mirror'
import { normalizeBotSidebarView } from '../../../../shared/bots/bot-sidebar-view'
import { orcaSignInServer } from '../../../bots/orca-sign-in-server'
import { hostname } from 'node:os'
import {
  botMachineGroupsSlotOf,
  readBotMachineGroups
} from '../../../bots/bot-machine-groups-store'

export const BOT_LIST_METHOD = defineMethod({
  name: 'bots.list',
  permission: 'workspace',
  share: SHARE_SCOPED,
  params: null,
  // webhooks: whether this host's Orca Cloud takes them, so a bot can be offered webhook.call;
  // threadReplies: whether it binds an event's run to its thread, for --results-to thread.
  // githubEvents2: whether it sends GitHub's newer events and label=, for trigger-options.
  // githubWorkflows: whether it sends github.workflow_finished, for trigger-options.
  // githubCiFinished: whether it sends github.ci_finished, for trigger-options and watch-pr.
  // waits: each bot's active waits; needsYou: its visible Needs you items for this caller.
  // connectorNeedsSignIn: Orca Cloud refused this host's sign-in, so nothing reaches its bots.
  // connectorStatus: signed out, needs sign-in (the app is signed in but the connector refuses it),
  // can't reach Orca Cloud, refused (connectorMessage says why), or ok; absent without Orca Cloud.
  // signInServer: this host's name when it is a headless server, whose signed-out copy names it;
  // null with a window (an older host omits it, so the CLI can't tell which).
  // botMachine: this host as a Bots section; botMachineGroups: the caller's own layout by machine,
  // absent for a caller with no slot here (bot-machine-groups-store.ts).
  handler: async (_params, context) => {
    const { runtime } = context
    const listing = runtime.bots.listing()
    const share = botShareScopedView(context)
    const scope = botShareScopeOf(context)
    const legacy = needsLegacyBotCounts(context)
    if (share && scope) {
      // None of this host's own state; the teammate's own Needs you count.
      return {
        bots: share['bots.list'](listing.bots),
        botsEnabled: listing.botsEnabled,
        ...(await listedNeedsYouFacts(runtime, { legacy, teammate: scope }))
      }
    }
    const ui = runtime.getUIState()
    const viewer = itemsViewerOf(context)
    const webhooks = runtime.getWebhooks()
    const signInServer = orcaSignInServer(runtime)
    const machineId = await runtime.readStoreInstallationId().catch(() => undefined)
    const slot = botMachineGroupsSlotOf(context)
    return {
      ...listing,
      // An empty map, not an absent one, says this host keeps item marks: clients tell it from an older host.
      bots: listing.bots.map((bot) => ({
        ...bot,
        itemsSeen: itemsSeenForViewer(viewer, bot),
        itemActivityMarks: bot.itemActivityMarks ?? {}
      })),
      // The host's Bot options, so a phone lists its bots as this sidebar does.
      botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
      botSidebarFolders: normalizeBotFolderMirror(ui.botSidebarFolders),
      ...(machineId ? { botMachine: { id: machineId, name: hostname().slice(0, 256) } } : {}),
      ...(slot ? { botMachineGroups: readBotMachineGroups(ui, slot) } : {}),
      ...(listing.bots.length > 0 ? await listedBotsFacts(runtime, legacy) : {}),
      ...(webhooks ? { webhooks: webhooks.advertised() } : {}),
      ...(runtime.getConnectorCloud()?.botListFacts() ?? {
        threadReplies: false,
        githubEvents2: false,
        githubWorkflows: false,
        githubCiFinished: false
      }),
      signInServer
    }
  }
})
