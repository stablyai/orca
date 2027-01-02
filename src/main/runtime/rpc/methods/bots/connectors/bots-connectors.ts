// `orca bot connectors`: what a bot can use where, merged live from desktop connectors and Orca Cloud.
import { readBotOwnNames } from '../../../../../bots/access/bot-own-names'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../shared/schema/lazy-zod-schema'
import {
  botLarkApps,
  botPluginAccounts,
  botTelegramBots,
  type Bot
} from '../../../../../../shared/bot-types'
import {
  botConnectorServices,
  type BotConnectorWorkspace,
  type BotConnectorsView,
  type LocalChatConnectorState
} from '../../../../../../shared/bots/connectors/bot-connectors-view'
import { gitHubLinkedAccounts } from '#shared/connector-bot-github-contract'
import { listsTeams } from '#shared/connector-cloud-features'
import { CONNECTOR_SOURCE_NAMES } from '../../../../../../shared/connectors/external-conversation-link'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import { pluginWorkspaceRef } from '#shared/connectors/plugin-chat-accounts'
import { BotConnectors } from '../../../../../../shared/rpc-contract/bots-look-around-params'
import { getAzureDevOpsAuthStatus } from '../../../../../azure-devops/client'
import { readGhSignIn } from '../../../../../bots/connectors/bot-local-sign-ins'
import { orcaSignInServer } from '../../../../../bots/hosts/orca-sign-in-server'
import { resolveGoogleConnect } from '../../../../../google/google-connect-slot'
import { readGoogleDefaultAccount } from '../../../../../google/google-credential-store'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { larkConnectorOn } from '../../../../../lark/lark-switch'
import {
  listLocalChatActions,
  type LocalChatActionRuntime
} from '../../../../../local-connectors/chat-actions'
import { ownerPostTarget } from '../../../../../local-connectors/post-to-owner'
import { telegramConnectorOn } from '../../../../../telegram/telegram-switch'
import type { BotMessagingHosts } from '../../../../agent-session/bots/bot-removal'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { withHostCloudClient } from './bots-slack'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { whomReadIsFor } from '../../../../../bots/turns/bot-read-for'
import { botSessionAgent } from '../../../../../bots/turns/bot-preamble'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_ACT_METHOD } from '../../connectors/connector-act'

type Workspaces = Pick<BotConnectorsView, 'workspaces' | 'workspacesNote'>

const RefView = lazyZodSchema(() => z.object({ ref: z.string(), label: z.string() }))
const Workspace = lazyZodSchema(() =>
  RefView.extend({ source: z.string(), places: z.array(RefView).optional() })
)
// One workspace this build can't read drops only that one.
const PlacesResult = lazyZodSchema(() =>
  z.object({
    workspaces: z
      .array(z.unknown())
      .transform((entries) => entries.flatMap((entry) => Workspace.safeParse(entry).data ?? []))
  })
)
const CloudVerb = lazyZodSchema(() =>
  z.object({ status: z.string(), reason: z.string().optional() })
)
const CapabilitiesResult = lazyZodSchema(() =>
  z.object({
    sources: z.array(
      z.object({
        source: z.string(),
        approveUrl: z.string().optional(),
        verbs: z.record(z.string(), CloudVerb).optional().catch(undefined)
      })
    )
  })
)

const OWNER_POST = 'orca bot post --to owner'

/** A paired app's tool and detail. The owner post takes no app, so only the one it reaches offers it. */
async function ownerPostRoute(
  source: LocalChatConnectorState['source'],
  bot: Bot,
  runtime: LocalChatActionRuntime,
  pairedDetail: string
): Promise<Pick<LocalChatConnectorState, 'tool' | 'detail'>> {
  const target = await ownerPostTarget(runtime, bot.id).catch(() => null)
  return target && target.source !== source
    ? {
        tool: 'orca bot reply',
        detail: `replies in waking chats; \`${OWNER_POST}\` currently goes to ${CONNECTOR_SOURCE_NAMES[target.source]}${source === 'telegram' ? '; no history' : ''}`
      }
    : { tool: OWNER_POST, detail: pairedDetail }
}

async function readLocalChatConnectors(
  bot: Bot,
  runtime: LocalChatActionRuntime,
  pluginAccountHost: BotMessagingHosts['chatAppHostLifecycle']
): Promise<{ services: LocalChatConnectorState[]; workspaces: BotConnectorWorkspace[] }> {
  const adapters = listLocalChatActions()
  const covered = new Set<string>()
  const services: LocalChatConnectorState[] = []
  const workspaces: BotConnectorWorkspace[] = []
  const results = await Promise.all(
    adapters.map(async (adapter) => ({
      source: adapter.source,
      caps: await adapter.capabilities(bot, runtime).catch(() => null),
      places: await adapter.places(bot, runtime).catch(() => [])
    }))
  )
  for (const { source, caps, places } of results) {
    if (caps) {
      covered.add(source)
      services.push(caps)
    }
    if (places.length > 0) {
      covered.add(source)
      workspaces.push(...places)
    }
  }
  const larkApps = botLarkApps(bot)
  if (!covered.has('lark') && larkApps.length > 0) {
    const larkOn = larkConnectorOn()
    const pairedOwner = larkApps.some((app) => Boolean(app.ownerOpenId))
    services.push({
      source: 'lark',
      actsAs: 'bot',
      available: larkOn,
      ...(!larkOn ? { unavailableReason: 'Feishu / Lark is turned off for this account.' } : {}),
      ...(pairedOwner
        ? await ownerPostRoute(
            'lark',
            bot,
            runtime,
            `replies in waking chats; paired owner DM via \`${OWNER_POST}\``
          )
        : { tool: 'orca bot reply', detail: 'replies in waking chats' })
    })
    workspaces.push(
      ...larkApps.map((app) => ({
        source: 'lark',
        ref: `lark:${encodeURIComponent(app.appId)}:workspace`,
        label: app.tenantName || app.botName || app.appId
      }))
    )
  }
  const telegramBots = botTelegramBots(bot)
  if (!covered.has('telegram') && telegramBots.length > 0) {
    const telegramOn = telegramConnectorOn()
    const pairedOwner = telegramBots.some((tb) => Boolean(tb.ownerTelegramUserId))
    services.push({
      source: 'telegram',
      actsAs: 'bot',
      available: telegramOn,
      ...(!telegramOn ? { unavailableReason: 'Telegram is turned off on this host.' } : {}),
      restrictions: ['no history'],
      ...(pairedOwner
        ? await ownerPostRoute(
            'telegram',
            bot,
            runtime,
            `replies in waking chats; paired owner DM via \`${OWNER_POST}\`; no history`
          )
        : { tool: 'orca bot reply', detail: 'replies in waking chats; no history' })
    })
    workspaces.push(
      ...telegramBots.map((tb) => ({
        source: 'telegram',
        ref: `telegram:${encodeURIComponent(tb.telegramBotId)}:workspace`,
        label: `@${tb.botUsername}`
      }))
    )
  }
  const pluginAccounts = botPluginAccounts(bot)
  if (pluginAccounts.length > 0) {
    const host = await pluginAccountHost?.startIfConfigured()
    const connected = new Map(
      host
        ?.list()
        .flatMap(({ account, botId, listedId, state }) =>
          botId === bot.id && state === 'connected'
            ? [[listedId, host.connection(account)?.limits.writesFirst] as const]
            : []
        )
    )
    const ownerPost = await ownerPostTarget(runtime, bot.id).catch(() => null)
    for (const { id, appName, name } of pluginAccounts) {
      const available = connected.has(id)
      const isOwnerPost =
        ownerPost?.source === 'plugin' && ownerPost.externalId.startsWith(`${id}:`)
      services.push({
        source: 'plugin',
        name: appName,
        actsAs: 'bot',
        available,
        ...(available ? {} : { unavailableReason: `Orca has no connection to ${appName} now.` }),
        ...(connected.get(id)
          ? {
              tool: 'orca chat-app',
              verbs: ['find', 'post'],
              ...(isOwnerPost ? { detail: `\`${OWNER_POST}\` goes here` } : {})
            }
          : { tool: 'orca bot reply', detail: 'replies in waking chats' })
      })
      workspaces.push({
        source: 'plugin',
        ref: pluginWorkspaceRef(id),
        label: name ? `${appName} · ${name}` : appName
      })
    }
  }
  if (!covered.has('imessage') && runtime.parts.bots.imessageHost) {
    const ownerPlace = await runtime.parts.bots.imessageHost.ownerPlace(bot.id).catch(() => null)
    if (ownerPlace) {
      services.push({
        source: 'imessage',
        actsAs: 'owner',
        available: true,
        restrictions: ['paired owner DM only'],
        ...(await ownerPostRoute(
          'imessage',
          bot,
          runtime,
          `paired owner DM only via \`${OWNER_POST}\``
        ))
      })
      const generation = ownerPlace.externalId.replace(/^imessage:/, '')
      workspaces.push({
        source: 'imessage',
        ref: `imessage:${encodeURIComponent(generation)}:workspace`,
        label: 'Owner DM'
      })
    }
  }
  return { services, workspaces }
}

/** The owner's GitHub names, in a turn that is the owner's alone. */
async function ownerGitHubLogins(
  context: RpcContext,
  botId: string,
  sessionId: string
): Promise<string[]> {
  const caller = sessionCallerOf(context.orchestrationCaller)?.sessionId
  const { turnFor } = await whomReadIsFor(context.runtime, botId, sessionId, caller)
  if (turnFor !== 'owner') {
    return []
  }
  const state = await withHostCloudClient(context, (client) => client.githubState()).catch(
    () => null
  )
  return state?.ok ? gitHubLinkedAccounts(state.value).map(({ login }) => login) : []
}

export const BOT_CONNECTORS_METHOD = defineMethod({
  name: 'bots.connectors',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotConnectors,
  handler: async ({ callerSessionId }, context): Promise<BotConnectorsView> => {
    const { runtime, pairedDeviceId } = context
    runtime.parts.bots.records.assertEnabled()
    // A session id names a chat only on its own host.
    const bot =
      pairedDeviceId === undefined
        ? botOfSession(runtime.parts.bots.records, callerSessionId)
        : null
    if (!bot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    // The cloud's own words when it can't answer: signed out, not connected yet, or an older cloud.
    const act = (verb: 'capabilities' | 'places') =>
      CONNECTOR_ACT_METHOD.handler({ sessionId: callerSessionId, verb, args: {} }, context)
    const ghSignIn = readGhSignIn()
    const conversation =
      getStructuredAgentSessionHost()?.deps.store.getConversation(callerSessionId)
    const [gh, own, capabilities, places, localChat] = await Promise.all([
      ghSignIn,
      readBotOwnNames(
        runtime.parts.bots,
        bot,
        {
          agent: botSessionAgent(bot.agent, conversation?.provider),
          sessionId: callerSessionId
        },
        ghSignIn
      ).then(async (ownNames) => ({
        ...(ownNames ? { ownNames } : {}),
        ...(ownNames?.github && ownNames.github !== 'owner'
          ? { ownerGitHubLogins: await ownerGitHubLogins(context, bot.id, callerSessionId) }
          : {})
      })),
      act('capabilities').catch((error: unknown) => (error instanceof Error ? error : null)),
      act('places').catch((error: unknown) => (error instanceof Error ? error : null)),
      readLocalChatConnectors(bot, runtime, runtime.parts.bots.chatAppHostLifecycle)
    ])
    const sources =
      capabilities && !(capabilities instanceof Error) && capabilities.ok
        ? CapabilitiesResult.safeParse(capabilities.result).data?.sources
        : undefined
    const listed =
      places && !(places instanceof Error) && places.ok
        ? PlacesResult.safeParse(places.result).data
        : undefined
    const mergedWorkspaces = [...(listed?.workspaces ?? []), ...localChat.workspaces]
    const workspaces: Workspaces = listed
      ? { workspaces: mergedWorkspaces }
      : {
          workspaces: mergedWorkspaces,
          workspacesNote:
            places instanceof Error
              ? places.message
              : places && !places.ok
                ? places.message
                : 'Orca Cloud could not list them.'
        }
    const googleConnect = await resolveGoogleConnect()
    const cloudHasTeams = listsTeams(runtime.parts.bots.getConnectorCloud()?.cloudFeatures())
    return {
      bot: bot.name,
      services: botConnectorServices(
        // A company stays saved when Teams is switched off again.
        cloudHasTeams ? bot : { ...bot, teamsCompanies: undefined },
        {
          gh,
          ...own,
          server: orcaSignInServer(runtime.parts.host),
          cloudFailure:
            capabilities instanceof Error
              ? capabilities.message
              : capabilities && !capabilities.ok
                ? capabilities.message
                : undefined,
          linear: await runtime.linearStatus().then(hasUsableLinearAccess, () => false),
          google: (await googleConnect?.accounts()) ?? [],
          googleApp: Boolean(await googleConnect?.client()),
          googleDefault: googleConnect ? await readGoogleDefaultAccount() : { email: null },
          azureBoards: (await getAzureDevOpsAuthStatus()).configured,
          localChat: localChat.services
        },
        sources
      ),
      ...workspaces
    }
  }
})
