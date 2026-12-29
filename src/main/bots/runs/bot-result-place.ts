// The one owner of a place in a chat app that a bot automation's results go to: which app it is in, whether
// whoever asks may choose it, and the post there.
import {
  CHAT_APPS,
  botResultApps,
  explicitRefSourceOf,
  isChatAppSource,
  isLocalChatAppSource,
  type ChatAppSource,
  type LocalChatAppSource
} from '#shared/connectors/chat-app-registry'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import type { AutomationBotResultsTo } from '#shared/automation-bot-target'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  ConnectorRefNotFoundError,
  type ConnectorRefResolver
} from '../../connector-cloud/connector-ref-resolution'
import type { ChannelLookup } from '../../automations/bot-automation-place-refs'
import {
  AmbiguousLocalPlaceError,
  getLocalChatActions,
  type LocalChatActionRuntime,
  type LocalResultPlace
} from '../../local-connectors/chat-actions'
import {
  enqueueLocalConversationPost,
  type PostToOwnerRuntime
} from '../../local-connectors/post-to-owner'

type ChannelResult = Extract<AutomationBotResultsTo, { channel: string }>

/** Whom a turn that names a place acts for, where that isn't the bot's owner alone. */
export type PlaceAskers = readonly BotRequestAsker[]

/** The place some words name, in whichever of the bot's chat apps it is; throws, in words, for none. */
export type ResultPlaceLookup = (
  bot: Bot,
  askers: PlaceAskers | undefined,
  ...asked: Parameters<ChannelLookup>
) => ReturnType<ChannelLookup>

/** The app a saved result place is in. */
export function resultPlaceApp(place: ChannelResult): ChatAppSource {
  const source = explicitRefSourceOf(place.ref ?? place.channel)
  return source && isChatAppSource(source) ? source : 'slack'
}

export function resultPlaceLookup(
  runtime: LocalChatActionRuntime,
  cloud: () => ConnectorRefResolver | null,
  cloudFeatures: () => ReadonlySet<string> | null
): ResultPlaceLookup {
  return async (bot, askers, written, inSlack) => {
    const features = cloudFeatures() ?? new Set<string>()
    const connected = botResultApps(bot, features)
    const findIn = async (app: ChatAppSource): Promise<ChannelResult> => {
      const { ref, label } = isLocalChatAppSource(app)
        ? await localPlace(runtime, app, bot, written, askers)
        : await cloudPlace(cloud(), app, bot, written, askers)
      return { channel: ref, ref, label }
    }
    const named = explicitRefSourceOf(written)
    if (named === 'slack') {
      return await inSlack()
    }
    if (named) {
      const app = connected.find((each) => each === named)
      if (!app) {
        throw new Error(notAPlaceOf(bot, named, features))
      }
      return await findIn(app)
    }
    // A name alone says no app: Slack's first, as before there were others, then the one that has it.
    const others = connected.filter((app) => app !== 'slack')
    if (others.length === 0 || connected.includes('slack')) {
      try {
        return await inSlack()
      } catch (error) {
        if (others.length === 0 || !(error instanceof ConnectorRefNotFoundError)) {
          throw error
        }
      }
    }
    const looks = await Promise.allSettled(others.map(findIn))
    const several = looks.find(
      (look) => look.status === 'rejected' && look.reason instanceof AmbiguousLocalPlaceError
    )
    if (several?.status === 'rejected') {
      throw several.reason
    }
    const found = looks.flatMap((look) => (look.status === 'fulfilled' ? [look.value] : []))
    if (found.length === 1 && found[0]) {
      return found[0]
    }
    throw new Error(
      found.length > 1
        ? [
            `"${written}" is in more than one chat app. Pass one of these refs:`,
            ...found.map(({ ref, label }) => `  ${ref}  ${label}`)
          ].join('\n')
        : looks
            .flatMap((look) => (look.status === 'rejected' ? [errorMessage(look.reason)] : []))
            .join('\n')
    )
  }
}

function notAPlaceOf(
  bot: Bot,
  source: keyof typeof CONNECTOR_SOURCE_NAMES,
  features: ReadonlySet<string>
): string {
  const name = CONNECTOR_SOURCE_NAMES[source]
  const app = isChatAppSource(source) ? CHAT_APPS[source] : null
  if (app?.ownerOnly) {
    return `Results go to no group in ${name}; --results-to owner sends them to your owner there.`
  }
  if (app?.resultsFeature && !features.has(app.resultsFeature)) {
    return `Results can't go to a channel in ${name} yet: this computer's Orca Cloud doesn't support it.`
  }
  return app?.resultsFeature || app?.verbs?.includes('post')
    ? `${bot.name} isn't connected to ${name}, so its results can't go there.`
    : `Results can't go to a channel in ${name} yet.`
}

function assertAskersMayChoose(app: ChatAppSource, askers: PlaceAskers | undefined, seen: boolean) {
  if (askers && !seen) {
    throw new Error(
      `Orca can't tell that whoever asks for this is in that place in ${CONNECTOR_SOURCE_NAMES[app]}, so nothing was saved. The bot's owner can choose it.`
    )
  }
}

async function cloudPlace(
  resolve: ConnectorRefResolver | null,
  app: ChatAppSource,
  bot: Bot,
  written: string,
  askers: PlaceAskers | undefined
): Promise<{ ref: string; label: string }> {
  if (!resolve) {
    throw new Error(
      "This computer's Orca Cloud can't look that up now. Try again once it's connected."
    )
  }
  assertAskersMayChoose(app, askers, false)
  return await resolve(bot.id, app, 'place', written)
}

async function localPlace(
  runtime: LocalChatActionRuntime,
  app: LocalChatAppSource,
  bot: Bot,
  written: string,
  askers?: PlaceAskers
): Promise<LocalResultPlace> {
  const find = getLocalChatActions(app)?.resultPlace
  if (!find) {
    throw new Error(`${CONNECTOR_SOURCE_NAMES[app]} isn't running on this computer.`)
  }
  const place = await find(runtime, bot, written)
  // One the owner's role stands for needs no look, as the turn's other people are each asked about.
  const others = (askers ?? []).filter(
    (asker) => asker.kind !== 'owner' && !(asker.kind === 'person' && asker.role === 'owner')
  )
  const seen = await Promise.all(
    others.map(async (asker) =>
      asker.kind === 'person' && asker.source === app
        ? await place.hasPerson(asker).catch(() => false)
        : false
    )
  )
  assertAskersMayChoose(app, askers, !askers || (others.length > 0 && seen.every(Boolean)))
  return place
}

/** Posts a run's result in an app on this computer, through the saved outbox: one postId posts once, also
 *  when a restart delivers the run again. Null: the place is in an app of Orca Cloud's. */
export async function postToLocalResultPlace(
  runtime: PostToOwnerRuntime & LocalChatActionRuntime,
  bot: Bot,
  place: ChannelResult,
  post: { postId: string; text: string; sessionId: string }
): Promise<{ error?: string } | null> {
  const app = resultPlaceApp(place)
  if (!isLocalChatAppSource(app)) {
    return null
  }
  try {
    // Checked again: the bot may have been taken out of the group since.
    const { conversation } = await localPlace(runtime, app, bot, place.ref ?? place.channel)
    return (await enqueueLocalConversationPost(runtime, { conversation, ...post }))
      ? {}
      : { error: 'Nothing was posted: the result could not be saved.' }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}
