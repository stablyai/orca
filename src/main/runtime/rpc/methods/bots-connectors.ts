// `orca bot connectors`: what a bot can use where, merged live from desktop connectors and Orca Cloud.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { botLarkApps, botTelegramBots, type Bot } from '../../../../shared/bot-types'
import {
  botConnectorServices,
  type BotConnectorWorkspace,
  type BotConnectorsView,
  type LocalChatConnectorState
} from '../../../../shared/bots/bot-connectors-view'
import { BotConnectors } from '../../../../shared/rpc-contract/bots-look-around-params'
import { readGhSignIn } from '../../../bots/bot-local-sign-ins'
import { orcaSignInServer } from '../../../bots/orca-sign-in-server'
import { resolveGoogleConnect } from '../../../google/google-connect-slot'
import { readGoogleDefaultAccount } from '../../../google/google-credential-store'
import { botOfSession } from '../../../bots/bot-session-tabs'
import {
  listLocalChatActions,
  type LocalChatActionRuntime,
  type LocalChatCapabilitiesView
} from '../../../local-connectors/chat-actions'
import { defineMethod, InvalidArgumentError } from '../core'
import { CONNECTOR_ACT_METHOD } from './connector-act'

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

function localStateFromAdapter(caps: LocalChatCapabilitiesView): LocalChatConnectorState {
  const verbs = Object.entries(caps.verbs)
    .filter(([, entry]) => entry && (entry.status === 'yes' || entry.status === 'partial'))
    .map(([verb]) => verb)
  const partialNotes = Object.entries(caps.verbs)
    .filter(([, entry]) => entry?.status === 'partial' && entry.reason)
    .map(([verb, entry]) => `${verb}: ${entry!.reason}`)
  const restrictions = [...(caps.restrictions ?? []), ...partialNotes]
  return {
    source: caps.source,
    tool: caps.command ? `orca ${caps.command}` : 'orca bot post --to owner',
    actsAs: caps.source === 'imessage' ? 'owner' : 'bot',
    available: caps.available,
    ...(caps.unavailableReason ? { unavailableReason: caps.unavailableReason } : {}),
    ...(verbs.length > 0 ? { verbs } : {}),
    ...(restrictions.length > 0 ? { restrictions } : {})
  }
}

async function readLocalChatConnectors(
  bot: Bot,
  runtime: LocalChatActionRuntime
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
      services.push(localStateFromAdapter(caps))
    }
    if (places.length > 0) {
      covered.add(source)
      workspaces.push(...places)
    }
  }
  const larkApps = botLarkApps(bot)
  if (!covered.has('lark') && larkApps.length > 0) {
    const pairedOwner = larkApps.some((app) => Boolean(app.ownerOpenId))
    services.push({
      source: 'lark',
      tool: pairedOwner ? 'orca bot post --to owner' : 'orca bot reply',
      actsAs: 'bot',
      available: true,
      detail: pairedOwner
        ? 'replies in waking chats; paired owner DM via `orca bot post --to owner`'
        : 'replies in waking chats'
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
    const pairedOwner = telegramBots.some((tb) => Boolean(tb.ownerTelegramUserId))
    services.push({
      source: 'telegram',
      tool: pairedOwner ? 'orca bot post --to owner' : 'orca bot reply',
      actsAs: 'bot',
      available: true,
      restrictions: ['no history'],
      detail: pairedOwner
        ? 'replies in waking chats; paired owner DM via `orca bot post --to owner`; no history'
        : 'replies in waking chats; no history'
    })
    workspaces.push(
      ...telegramBots.map((tb) => ({
        source: 'telegram',
        ref: `telegram:${encodeURIComponent(tb.telegramBotId)}:workspace`,
        label: `@${tb.botUsername}`
      }))
    )
  }
  if (!covered.has('imessage') && runtime.imessageHost) {
    const ownerPlace = await runtime.imessageHost.ownerPlace(bot.id).catch(() => null)
    if (ownerPlace) {
      services.push({
        source: 'imessage',
        tool: 'orca bot post --to owner',
        actsAs: 'owner',
        available: true,
        restrictions: ['paired owner DM only'],
        detail: 'paired owner DM only via `orca bot post --to owner`'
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

export const BOT_CONNECTORS_METHOD = defineMethod({
  name: 'bots.connectors',
  permission: 'workspace',
  share: 'not-shared',
  params: BotConnectors,
  handler: async ({ callerSessionId }, context): Promise<BotConnectorsView> => {
    const { runtime, pairedDeviceId } = context
    runtime.bots.assertEnabled()
    // A session id names a chat only on its own host.
    const bot = pairedDeviceId === undefined ? botOfSession(runtime.bots, callerSessionId) : null
    if (!bot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    // The cloud's own words when it can't answer: signed out, not connected yet, or an older cloud.
    const act = (verb: 'capabilities' | 'places') =>
      CONNECTOR_ACT_METHOD.handler({ sessionId: callerSessionId, verb, args: {} }, context)
    const [gh, capabilities, places, localChat] = await Promise.all([
      readGhSignIn(),
      act('capabilities').catch((error: unknown) => (error instanceof Error ? error : null)),
      act('places').catch((error: unknown) => (error instanceof Error ? error : null)),
      readLocalChatConnectors(bot, runtime)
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
    return {
      bot: bot.name,
      services: botConnectorServices(
        bot,
        {
          gh,
          server: orcaSignInServer(runtime),
          cloudFailure:
            capabilities instanceof Error
              ? capabilities.message
              : capabilities && !capabilities.ok
                ? capabilities.message
                : undefined,
          linear: (await runtime.linearStatus()).connected,
          google: (await googleConnect?.accounts()) ?? [],
          googleApp: Boolean(await googleConnect?.client()),
          googleDefault: googleConnect ? await readGoogleDefaultAccount() : { email: null },
          localChat: localChat.services
        },
        sources
      ),
      ...workspaces
    }
  }
})
