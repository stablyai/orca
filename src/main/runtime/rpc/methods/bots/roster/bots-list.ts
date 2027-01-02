import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { defineMethod } from '../../../core'
import { itemsSeenForViewer, itemsViewerOf } from '../items/owner-person'
import { decideBotWorkIntro } from '../work-intro'
import { listedBotsFacts, listedNeedsYouFacts, needsLegacyBotCounts } from './list-facts'
import { normalizeBotFolderMirror } from '#shared/bots/folders/bot-folder-mirror'
import { normalizeBotSidebarView } from '#shared/bots/sidebar/bot-sidebar-view'
import { orcaSignInServer } from '../../../../../bots/hosts/orca-sign-in-server'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'

export const BOT_LIST_METHOD = defineMethod({
  name: 'bots.list',
  permission: 'workspace',
  share: SHARE_SCOPED,
  callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
  params: null,
  // webhooks: whether this host's Orca Cloud takes them, so a bot can be offered webhook.call;
  // threadReplies: whether it binds an event's run to its thread, for --results-to thread.
  // githubEvents2: whether it sends GitHub's newer events and label=, for trigger-options.
  // githubWorkflows: whether it sends github.workflow_finished, for trigger-options.
  // githubCiFinished: whether it sends github.ci_finished, for trigger-options and watch-pr.
  // githubReleases: whether it sends github.release_published, for trigger-options.
  // teams: its Orca account has Microsoft Teams, for a phone's Who can ask.
  // teamsEvents: whether it sends events of Teams, for trigger-options; absent when it doesn't.
  // waits: each bot's active waits; needsYou: its visible Needs you items for this caller.
  // workIntro: whether the owner still has to hear that how bots work is theirs to change.
  // connectorNeedsSignIn: Orca Cloud refused this host's sign-in, so nothing reaches its bots.
  // connectorStatus: signed out, needs sign-in (the app is signed in but the connector refuses it),
  // can't reach Orca Cloud, refused (connectorMessage says why), or ok; absent without Orca Cloud.
  // signInServer: this host's name when it is a headless server, whose signed-out copy names it;
  // null with a window (an older host omits it, so the CLI can't tell which).
  handler: async (_params, context) => {
    const { runtime } = context
    const listing = runtime.parts.bots.records.listing()
    const share = botShareScopedView(context)
    const scope = botShareScopeOf(context)
    const legacy = needsLegacyBotCounts(context)
    const workChoiceDefaults = runtime.parts.bots.records.workChoices(null)
    if (share && scope) {
      // None of this host's own state; the teammate's own Needs you count.
      return {
        bots: share['bots.list'](listing.bots).map((bot) => ({ ...bot, workChoiceDefaults })),
        botsEnabled: listing.botsEnabled,
        ...(await listedNeedsYouFacts(runtime, { legacy, teammate: scope }))
      }
    }
    const ui = runtime.parts.commands.getUIState()
    const viewer = itemsViewerOf(context)
    const { departures } = runtime.parts.bots.records
    const moving = new Map(departures.labels())
    const movedHomes = departures.movedHomes()
    const webhooks = runtime.parts.commands.automations.getWebhooks()
    const signInServer = orcaSignInServer(runtime.parts.host)
    return {
      ...listing,
      // An empty map, not an absent one, says this host keeps item marks: clients tell it from an older host.
      bots: listing.bots.map((bot) => ({
        ...bot,
        workChoiceDefaults,
        itemsSeen: itemsSeenForViewer(viewer, bot),
        itemActivityMarks: bot.itemActivityMarks ?? {},
        // The computer it is on its way to, while it takes no messages here.
        ...(moving.has(bot.id) ? { movingTo: moving.get(bot.id) } : {})
      })),
      // A phone that has one of them open leaves it.
      ...(movedHomes.length > 0 ? { movedHomes } : {}),
      // The host's Bot options, so a phone lists its bots as this sidebar does.
      botSidebarView: normalizeBotSidebarView(ui.botSidebarView),
      botSidebarFolders: normalizeBotFolderMirror(ui.botSidebarFolders),
      workIntro: await decideBotWorkIntro(runtime, listing.bots),
      ...(listing.bots.length > 0 ? await listedBotsFacts(runtime, legacy) : {}),
      ...(webhooks ? { webhooks: webhooks.advertised() } : {}),
      ...(runtime.parts.bots.getConnectorCloud()?.botListFacts() ?? {
        threadReplies: false,
        githubEvents2: false,
        githubWorkflows: false,
        githubCiFinished: false,
        githubReleases: false
      }),
      signInServer
    }
  }
})
