// What a person has to sign in to again once the bot has moved. Every bot on a computer can use its GitHub and
// Linear, so both computers are asked. Only what is known to lack is named; the rest is said to be unchecked.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { botLarkApps, botPluginAccounts, botTelegramBots, type Bot } from '#shared/bot-types'
import { botGoogleAccess } from '#shared/google/google-bot-accounts'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotMoveOffered } from '#shared/rpc-contract/bot-move-start'
import {
  BotMoveStepReply,
  type BotMoveStep,
  type BotMoveTools,
  type MovingChatApp
} from '#shared/rpc-contract/bot-move-step'

/** The question opens by then, whatever is still missing: one limit for all that is asked. */
const ASKS_MS = 5_000

export type BotMoveNeeds = {
  /** Names of apps, in the order they are told. */
  apps: string[]
  /** Its Google accounts come along as a copy, which belongs to the whole computer there. */
  copiesGoogle: boolean
  tools: string[]
  /** Programs that the bot's tools start and the new computer doesn't have. */
  programs: string[]
  /** Why the bot's agent can't work there yet. */
  agent: 'missing' | 'signed-out' | null
  /** Something that matters failed, or wasn't answered in time. */
  unchecked: boolean
}

async function askStep(
  target: RuntimeClientTarget,
  step: BotMoveStep,
  offer?: Pick<BotMoveOffered, 'botId' | 'offerId'>
): Promise<BotMoveStepReply> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  const heard = {
    onEvent: (frame: unknown) => (frame === 'checking' ? undefined : resolve(frame)),
    onClose: reject,
    onError: reject
  }
  const stream = await (offer
    ? subscribeRuntimeRpc(
        target,
        'botMove.offered',
        { ...offer, call: { method: 'botMove.step', params: step } },
        heard
      )
    : subscribeRuntimeRpc(target, 'botMove.step', step, heard))
  return BotMoveStepReply.parse(await promise.finally(() => stream.unsubscribe()))
}

/** What of the bot's folder its old owner keeps. Null: not known in time. `over`: the offer is. */
export async function staysWithOwner(
  from: RuntimeClientTarget,
  botId: string,
  { id, installationId }: { id: string; installationId: string }
): Promise<readonly string[] | 'over' | null> {
  const late = new Promise<null>((done) => setTimeout(() => done(null), ASKS_MS))
  const look = askStep(from, { action: 'look', installationId, botId }, { botId, offerId: id })
  const reply = await Promise.race([look.catch(() => null), late])
  if (reply && 'reason' in reply && reply.reason === 'cancelled') {
    return 'over'
  }
  return (reply && 'stays' in reply && reply.stays) || null
}

const installationOf = async (target: RuntimeClientTarget): Promise<string> => {
  const { hostDescriptor } = await callRuntimeRpc(target, 'status.get')
  if (!hostDescriptor) {
    throw new Error('host_descriptor_missing')
  }
  return hostDescriptor.installationId
}

/** `work`, or null when it fails or isn't there in time. */
type OrNull = <T>(work: Promise<T>) => Promise<T | null>

const hasGh = (target: RuntimeClientTarget) =>
  callRuntimeRpc(target, 'preflight.check', {}).then(({ gh }) => gh.authenticated)
const hasLinear = (target: RuntimeClientTarget) =>
  callRuntimeRpc(target, 'linear.status').then(hasUsableLinearAccess)

async function needsOfTools(
  bot: Bot,
  from: RuntimeClientTarget,
  to: RuntimeClientTarget,
  orNull: OrNull
) {
  const tools = await orNull(
    installationOf(from)
      .then((installationId) => askStep(from, { action: 'tools', installationId, botId: bot.id }))
      .then((reply): BotMoveTools | null => ('tools' in reply ? reply : null))
  )
  const { programs = [] } = tools ?? {}
  const [composio, there] = await Promise.all([
    tools?.composio ? orNull(callRuntimeRpc(to, 'bots.composio.key')) : null,
    orNull(
      installationOf(to)
        .then((installationId) =>
          askStep(to, { action: 'programs', installationId, agent: bot.agent, programs })
        )
        .then((reply) => ('keeps' in reply ? reply : null))
    )
  ])
  return {
    // What can't be locked away there stays, and it has to be signed in to again.
    tools: [...(tools?.tools ?? []), ...(there?.keeps === false ? (tools?.saved ?? []) : [])],
    keeps: there?.keeps !== false,
    off: [...(tools?.off ?? []), ...(there?.off ?? [])],
    composio: composio !== null && composio.key !== 'ok',
    programs: there ? programs.filter((each) => !there.programs.includes(each)) : [],
    unchecked: !tools || tools.unchecked || !there || (tools.composio && !composio)
  }
}

export async function readBotMoveNeeds(
  bot: Bot,
  from: RuntimeClientTarget,
  to: RuntimeClientTarget
): Promise<BotMoveNeeds> {
  const late = new Promise<null>((done) => setTimeout(() => done(null), ASKS_MS))
  const orNull: OrNull = (work) => Promise.race([work.catch(() => null), late])
  const [gh, ghThere, linear, linearThere, imessage, own, listing] = await Promise.all([
    orNull(hasGh(from)),
    orNull(hasGh(to)),
    orNull(hasLinear(from)),
    orNull(hasLinear(to)),
    orNull(
      // A computer without iMessage answers, too: that it isn't there.
      callRuntimeRpc(from, 'bots.imessage.setup', { action: 'state' }).then(
        (result) =>
          result.ok &&
          result.value !== null &&
          'botId' in result.value &&
          result.value.botId === bot.id
      )
    ),
    needsOfTools(bot, from, to, orNull),
    orNull(
      callRuntimeRpc(to, 'agentSession.modelCatalog', { agent: bot.agent, waitForListing: true })
    )
  ])
  const noAgent = listing?.unavailable?.reason
  const usesGoogle = botGoogleAccess(bot).kind !== 'off'
  const comesAlong = (app: MovingChatApp) => own.keeps && !own.off.includes(app)
  const apps = [
    gh && ghThere === false && 'GitHub',
    !own.keeps && usesGoogle && 'Google',
    linear && linearThere === false && 'Linear',
    !comesAlong('telegram') && botTelegramBots(bot).length > 0 && 'Telegram',
    !comesAlong('lark') && botLarkApps(bot).length > 0 && 'Lark',
    imessage && 'iMessage',
    ...botPluginAccounts(bot).map(({ appName }) => appName),
    own.composio && 'Composio'
  ].filter((name): name is string => Boolean(name))
  // No answer, one that is not final, or a list kept from before the last check failed.
  const isAgentUnknown =
    !listing ||
    (!noAgent &&
      (listing.origin === 'unknown' ||
        Boolean(listing.listingInProgress || listing.waitExpired || listing.probeFailed)))
  // Without it here, it doesn't matter there.
  const isUnknown = (here: boolean | null, there: boolean | null) =>
    here === null || (here && there === null)
  return {
    apps: [...new Set(apps)],
    copiesGoogle: own.keeps && usesGoogle,
    tools: own.tools,
    programs: own.programs,
    agent: noAgent === 'notSignedIn' ? 'signed-out' : noAgent ? 'missing' : null,
    unchecked:
      own.unchecked ||
      isAgentUnknown ||
      imessage === null ||
      isUnknown(gh, ghThere) ||
      isUnknown(linear, linearThere)
  }
}
