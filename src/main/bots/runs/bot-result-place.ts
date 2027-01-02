// The one owner of a place in a chat app that a bot automation's results go to: its app, who may choose it, the post.
import { z } from 'zod'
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
import type {
  BotResultPlace,
  BotResultPlaces,
  SavedResultPlace
} from '#shared/bots/connectors/bot-result-places'
import { CONNECTOR_CLOUD_RESULT_PLACES_FEATURE } from '#shared/connector-cloud-features'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { errorMessage } from '#shared/errors/error-message'
import {
  ConnectorRefInexactError,
  ConnectorRefNotFoundError,
  type ConnectorRefResolver
} from '../../connector-cloud/connector-ref-resolution'
import { automationRunCodedError } from '#shared/automations/history/automation-run-failure-copy'
import { BOT_RUN_RESULT_COPY as COPY } from './bot-run-result-note'
import type { ChannelLookup } from '../../automations/bot-automation-place-refs'
import {
  getLocalChatActions,
  NoSuchLocalPlaceError,
  type LocalChatActionRuntime,
  type LocalResultPlace,
  type LocalResultPlaces
} from '../../local-connectors/chat-actions'
import {
  localGroupConversation,
  localPostDeliveryId,
  localPostRefusal,
  localPostsSettled,
  localReplyAccount
} from '../../external-conversations/local-connector-replies'
import {
  enqueueLocalConversationPost,
  type PostToOwnerRuntime
} from '../../local-connectors/post-to-owner'

// Together under the 30 seconds a caller waits: the connection, then the list. Apps on this computer stop
// after 10 seconds themselves, with what they have by then.
const CLOUD_CONNECT_LIMIT_MS = 10_000
const CLOUD_PLACES_LIMIT_MS = 15_000
const LOCAL_PLACES_LIMIT_MS = 12_000

type ResultPlace = Extract<AutomationBotResultsTo, object>
type ChannelResult = Extract<ResultPlace, { channel: string }>
// Results go to no chat app of a plugin yet.
type LocalResultApp = ChatAppSource & LocalChatAppSource

// Any other failure leaves open whether the app has the place.
const NO_SUCH_PLACE = [ConnectorRefNotFoundError, ConnectorRefInexactError, NoSuchLocalPlaceError]

/** Whom a turn that names a place acts for, where that isn't the bot's owner alone. */
export type PlaceAskers = readonly BotRequestAsker[]

/** The place some words name, in whichever of the bot's chat apps it is; throws, in words, for none. */
export type ResultPlaceLookup = (
  bot: Bot,
  askers: PlaceAskers | undefined,
  ...asked: Parameters<ChannelLookup>
) => ReturnType<ChannelLookup>

const resultRefSource = (written: string) =>
  /^feishu:/i.test(written) ? 'lark' : explicitRefSourceOf(written)

/** The app a saved result place is in. */
export function resultPlaceApp(place: ChannelResult): ChatAppSource {
  const source = resultRefSource(place.ref ?? place.channel)
  return source && isChatAppSource(source) ? source : 'slack'
}

export function resultPlaceLookup(
  runtime: LocalChatActionRuntime,
  cloud: () => ConnectorRefResolver | null,
  cloudFeatures: () => ReadonlySet<string> | null
): ResultPlaceLookup {
  return async (bot, askers, written, inSlack) => {
    const connected = botResultApps(bot)
    const findIn = async (app: ChatAppSource): Promise<ChannelResult> => {
      const { ref, label } = isLocalChatAppSource(app)
        ? await localPlace(runtime, app, bot, written, askers)
        : await cloudPlace(cloud(), cloudFeatures(), app, bot, written, askers)
      return { channel: ref, ref, label }
    }
    const named = resultRefSource(written)
    const others = connected.filter((app) => app !== 'slack')
    if (named === 'slack' || (!named && others.length === 0)) {
      return await inSlack()
    }
    if (named) {
      const app = others.find((each) => each === named)
      if (!app) {
        throw new Error(notAPlaceOf(bot, named))
      }
      return await findIn(app)
    }
    // A name alone says no app: Slack's first, as before there were others. Another app has it only when
    // all the rest say they don't.
    const missed: string[] = []
    const unsure: string[] = []
    const look = (find: Promise<ResultPlace>) =>
      find.catch((error: unknown) => {
        const none = NO_SUCH_PLACE.some((kind) => error instanceof kind)
        ;(none ? missed : unsure).push(errorMessage(error))
        return null
      })
    const first = connected.includes('slack') && (await look(inSlack()))
    if (first) {
      return first
    }
    const looks = await Promise.all(others.map((app) => look(findIn(app))))
    const found = looks.filter((place) => place !== null)
    if (found[0] && found.length === 1 && unsure.length === 0) {
      return found[0]
    }
    throw new Error(
      found.length === 0
        ? [...unsure, ...missed].join('\n')
        : [
            `"${written}" is, or may be, in more than one chat app. Pass the ref of the one you mean:`,
            ...found.map(({ ref, label }) => `  ${ref}  ${label}`),
            ...unsure
          ].join('\n')
    )
  }
}

/** What the list needs of Orca Cloud. */
export type ResultPlacesCloud = Pick<ConnectorCloud, 'call' | 'cloudFeatures' | 'withConnection'>

/** Where a bot's results can go, for its owner to pick from. With `query`, only what Orca Cloud finds by it:
 *  the whole list has every other app's. Whether the saved place still works is asked by itself. */
export async function botResultPlaces(
  runtime: LocalChatActionRuntime,
  cloud: ResultPlacesCloud | null,
  bot: Bot,
  { query, saved }: { query?: string; saved?: string }
): Promise<BotResultPlaces> {
  const connected = botResultApps(bot)
  // Orca Cloud lists no Teams channels yet.
  const apps = connected.filter((app) => app !== 'teams')
  const inCloud = apps.filter((app) => !isLocalChatAppSource(app))
  const savedApp = saved ? resultRefSource(saved) : null
  const savedAt = savedApp && isLocalChatAppSource(savedApp) ? groupOf(saved!) : undefined
  // Only our own records say so: a list says nothing of a place it lacks.
  const isGone =
    savedAt === null ||
    (savedApp !== null && isChatAppSource(savedApp) && !connected.includes(savedApp))
  const [clouds, locals] = await Promise.all([
    cloudPlaces(cloud, bot, inCloud, {
      query,
      saved: inCloud.some((app) => app === savedApp) ? saved : undefined
    }),
    query ? [] : Promise.all(apps.filter(isLocalChatAppSource).map(listLocal))
  ])
  const listed =
    savedAt && locals.flatMap(({ places }) => places).find(({ ref }) => groupOf(ref) === savedAt)
  const now = isGone ? { gone: true as const } : listed ? { name: listed.name } : clouds?.saved
  const lists = clouds && [...clouds.lists, ...locals]
  const inState = (state: LocalResultPlaces['state']) =>
    (lists ?? []).filter((list) => list.state === state).map(({ app }) => app)
  return {
    places:
      lists?.flatMap(({ app, places }) =>
        places
          .toSorted((a, b) => a.name.localeCompare(b.name))
          .map((place): BotResultPlace => ({ ...place, app }))
      ) ?? null,
    failed: inState('failed'),
    more: inState('more'),
    ...(now ? { saved: now } : {})
  }

  function groupOf(ref: string): string | null {
    return localGroupConversation(bot, ref.replace(/^feishu:/i, 'lark:'))?.externalId ?? null
  }

  async function listLocal(app: LocalResultApp) {
    const listing = getLocalChatActions(app)?.resultPlaces(runtime, bot)
    const list = listing && (await withTimeout(listing, LOCAL_PLACES_LIMIT_MS, null))
    return { app, places: [], state: 'failed' as const, ...list }
  }
}

const CloudPlaces = lazyZodSchema(() =>
  z.object({
    saved: z
      .union([z.object({ gone: z.literal(true) }), z.object({ name: z.string().optional() })])
      .optional(),
    apps: z.array(
      z.object({
        source: z.string(),
        places: z.array(
          z.object({
            ref: z.string(),
            name: z.string(),
            workspace: z.string().optional(),
            joins: z.literal(true).optional()
          })
        ),
        state: z.enum(['complete', 'more', 'failed'])
      })
    )
  })
)

/** Null: this cloud can't list one of these apps, so there is no whole list to pick from. */
async function cloudPlaces(
  cloud: ResultPlacesCloud | null,
  bot: Bot,
  apps: readonly ChatAppSource[],
  asked: { query?: string; saved?: string }
): Promise<{
  lists: ({ app: ChatAppSource } & LocalResultPlaces)[]
  saved?: SavedResultPlace
} | null> {
  if (apps.length === 0) {
    return { lists: [] }
  }
  const failed = (which: readonly ChatAppSource[]) => ({
    lists: which.map((app) => ({ app, places: [], state: 'failed' as const }))
  })
  const connection = cloud?.withConnection(async () => cloud.cloudFeatures())
  const features = connection && (await withTimeout(connection, CLOUD_CONNECT_LIMIT_MS, null))
  if (!cloud || !features) {
    return failed(apps)
  }
  if (!features.has(CONNECTOR_CLOUD_RESULT_PLACES_FEATURE)) {
    return null
  }
  const taken = apps.filter((app) => !notTakenByCloud(app, features))
  const call = cloud.call(
    `${CONNECTOR_PATHS.bots}/${encodeURIComponent(bot.id)}/result-places`,
    { search: asked.query, saved: asked.saved },
    CloudPlaces,
    { timeoutMs: CLOUD_PLACES_LIMIT_MS }
  )
  const answer = await withTimeout(call, CLOUD_PLACES_LIMIT_MS, null)
  if (!answer?.ok) {
    return failed(taken)
  }
  const lists = taken.flatMap((app) => {
    const list = answer.value.apps.find(({ source }) => source === app)
    return list ? [{ app, places: list.places, state: list.state }] : []
  })
  return lists.length < taken.length ? null : { lists, saved: answer.value.saved }
}

function notAPlaceOf(bot: Bot, source: keyof typeof CONNECTOR_SOURCE_NAMES): string {
  const name = CONNECTOR_SOURCE_NAMES[source]
  const app = isChatAppSource(source) ? CHAT_APPS[source] : null
  if (app?.ownerOnly) {
    return `Results go to no group in ${name}; --results-to owner sends them to your owner there.`
  }
  return isLocalChatAppSource(source) || app?.resultsFeature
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

/** Why Orca Cloud can't post results in this app, once it has said what it takes. */
function notTakenByCloud(app: ChatAppSource, features: ReadonlySet<string>): string | null {
  const { label, resultsFeature } = CHAT_APPS[app]
  return resultsFeature && !features.has(resultsFeature)
    ? `Results can't go to a channel in ${label} yet: this computer's Orca Cloud doesn't support it.`
    : null
}

async function cloudPlace(
  resolve: ConnectorRefResolver | null,
  features: ReadonlySet<string> | null,
  app: ChatAppSource,
  bot: Bot,
  written: string,
  askers: PlaceAskers | undefined
): Promise<{ ref: string; label: string }> {
  const notTaken = features && notTakenByCloud(app, features)
  if (notTaken) {
    throw new ConnectorRefNotFoundError(notTaken)
  }
  if (!features || !resolve) {
    throw new Error(
      "This computer's Orca Cloud can't look that up now. Try again once it's connected."
    )
  }
  assertAskersMayChoose(app, askers, false)
  return await resolve(bot.id, app, 'place', written)
}

async function localPlace(
  runtime: LocalChatActionRuntime,
  app: LocalResultApp,
  bot: Bot,
  written: string,
  askers: PlaceAskers | undefined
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
 *  when a restart delivers the run again. Null: Orca Cloud posts it, or says itself why not. */
export async function postToLocalResultPlace(
  runtime: PostToOwnerRuntime,
  bot: Bot,
  place: ChannelResult,
  post: { postId: string; text: string; sessionId: string },
  /** What Orca Cloud takes, once it has said so: null when it doesn't, undefined when signed out. */
  cloudTakes: () => Promise<ReadonlySet<string> | null | undefined>
): Promise<ReturnType<typeof automationRunCodedError> | { error?: never } | null> {
  const app = resultPlaceApp(place)
  if (!isLocalChatAppSource(app)) {
    // An older cloud would take the words and not know the app.
    const features = CHAT_APPS[app].resultsFeature ? await cloudTakes() : undefined
    if (features === null) {
      return automationRunCodedError('botCloudDisconnected', COPY.cloudOff)
    }
    const notTaken = features && notTakenByCloud(app, features)
    return notTaken ? automationRunCodedError('botCloudPostFailed', notTaken) : null
  }
  const conversation = localGroupConversation(bot, place.ref ?? place.channel)
  const account = conversation && localReplyAccount(conversation)
  if (!account) {
    return automationRunCodedError('botLocalPostFailed', notAPlaceOf(bot, app))
  }
  const deliveryId = localPostDeliveryId(post.postId, account, conversation.externalId)
  const refusal = localPostRefusal(deliveryId)
  const saved = await enqueueLocalConversationPost(runtime, { conversation, ...post })
  if (!saved) {
    localPostsSettled([deliveryId], null)
  }
  const error = saved ? await refusal : 'Nothing was posted: the result could not be saved.'
  return error ? automationRunCodedError('botLocalPostFailed', error) : {}
}
