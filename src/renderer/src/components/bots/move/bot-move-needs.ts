// What a person has to sign in to again once the bot has moved. Both computers are asked, so that only what the
// new one lacks is named. What it doesn't answer counts as lacking.
import { connectorHostCall } from '@/lib/bot-connector-host-calls'
import type { IMessageCard } from '#shared/connector-imessage-contract'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import {
  botLarkApps,
  botLinearWorkspaces,
  botPluginAccounts,
  botTelegramBots,
  type Bot
} from '#shared/bot-types'
import {
  botGoogleAccess,
  botMayUseGoogleAccount,
  googleEmailKey
} from '#shared/google/google-bot-accounts'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  BotMoveStepReply,
  type BotMoveStep,
  type BotMoveTools
} from '#shared/rpc-contract/bot-move-step'

/** The question opens by then, whatever is still missing. */
const ASKS_MS = 5_000

export type BotMoveNeeds = {
  /** Names of apps, in the order they are told. */
  apps: string[]
  tools: string[]
  /** Programs that the bot's tools start and the new computer doesn't have. */
  programs: string[]
  /** Why the bot's agent can't work there yet; null when it can, or nobody knows. */
  agent: 'missing' | 'signed-out' | null
}

async function askStep(target: RuntimeClientTarget, step: BotMoveStep): Promise<BotMoveStepReply> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>()
  const stream = await subscribeRuntimeRpc(target, 'botMove.step', step, {
    onEvent: (frame) => (frame === 'checking' ? undefined : resolve(frame)),
    onClose: reject,
    onError: reject
  })
  return BotMoveStepReply.parse(await promise.finally(() => stream.unsubscribe()))
}

const installationOf = async (target: RuntimeClientTarget): Promise<string> => {
  const { hostDescriptor } = await callRuntimeRpc(target, 'status.get')
  if (!hostDescriptor) {
    throw new Error('host_descriptor_missing')
  }
  return hostDescriptor.installationId
}

/** `work`, or null when it fails or takes too long. */
const orNull = <T>(work: Promise<T>): Promise<T | null> =>
  Promise.race([
    work.catch(() => null),
    new Promise<null>((done) => setTimeout(() => done(null), ASKS_MS))
  ])

const hasGh = (target: RuntimeClientTarget) =>
  orNull(callRuntimeRpc(target, 'preflight.check', {}).then(({ gh }) => gh.authenticated))
const hasLinear = (target: RuntimeClientTarget) =>
  orNull(callRuntimeRpc(target, 'linear.status').then(hasUsableLinearAccess))
const googleAccounts = (target: RuntimeClientTarget) =>
  orNull(
    callRuntimeRpc(target, 'google.status', {}).then(({ accounts }) =>
      accounts.flatMap(({ email, status }) => (status === 'connected' ? [email] : []))
    )
  )

async function lacksGoogle(bot: Bot, from: RuntimeClientTarget, to: RuntimeClientTarget) {
  const access = botGoogleAccess(bot)
  if (access.kind === 'off') {
    return false
  }
  const [its, there] = await Promise.all([googleAccounts(from), googleAccounts(to)])
  const used = its?.filter((email) => botMayUseGoogleAccount(access, email))
  const known = new Set(there?.map(googleEmailKey))
  return used?.some((email) => !known.has(googleEmailKey(email))) ?? true
}

async function needsOfTools(bot: Bot, from: RuntimeClientTarget, to: RuntimeClientTarget) {
  const tools = await orNull(
    installationOf(from)
      .then((installationId) => askStep(from, { action: 'tools', installationId, botId: bot.id }))
      .then((reply): BotMoveTools | null => ('tools' in reply ? reply : null))
  )
  const { programs = [] } = tools ?? {}
  const [composio, there] = await Promise.all([
    tools?.composio ? orNull(callRuntimeRpc(to, 'bots.composio.key')) : null,
    programs.length > 0
      ? orNull(
          installationOf(to)
            .then((installationId) => askStep(to, { action: 'programs', installationId, programs }))
            .then((reply) => ('programs' in reply ? reply.programs : null))
        )
      : null
  ])
  return {
    tools: tools?.tools ?? [],
    composio: tools?.composio === true && composio?.key !== 'ok',
    programs: there ? programs.filter((each) => !there.includes(each)) : []
  }
}

async function agentThere(bot: Bot, to: RuntimeClientTarget): Promise<BotMoveNeeds['agent']> {
  const listing = await orNull(
    callRuntimeRpc(to, 'agentSession.modelCatalog', { agent: bot.agent, waitForListing: true })
  )
  const reason = listing?.unavailable?.reason
  return reason === 'notSignedIn' ? 'signed-out' : reason ? 'missing' : null
}

export async function readBotMoveNeeds(
  bot: Bot,
  from: RuntimeClientTarget,
  to: RuntimeClientTarget
): Promise<BotMoveNeeds> {
  const usesLinear = botLinearWorkspaces(bot).length > 0
  const [gh, ghThere, google, linear, linearThere, imessage, own, agent] = await Promise.all([
    hasGh(from),
    hasGh(to),
    lacksGoogle(bot, from, to),
    usesLinear ? hasLinear(from) : false,
    usesLinear ? hasLinear(to) : false,
    orNull(
      connectorHostCall<'bots.imessage.setup', IMessageCard | null>(
        bot.hostId,
        'bots.imessage.setup',
        { action: 'state' }
      ).then((result) => result.ok && result.value?.botId === bot.id)
    ),
    needsOfTools(bot, from, to),
    agentThere(bot, to)
  ])
  const apps = [
    gh && !ghThere && 'GitHub',
    google && 'Google',
    linear && !linearThere && 'Linear',
    botTelegramBots(bot).length > 0 && 'Telegram',
    botLarkApps(bot).length > 0 && 'Lark',
    imessage && 'iMessage',
    ...botPluginAccounts(bot).map(({ appName }) => appName),
    own.composio && 'Composio'
  ].filter((name): name is string => Boolean(name))
  return { apps: [...new Set(apps)], tools: own.tools, programs: own.programs, agent }
}
