// What Orca signed in to for a bot goes to its new computer, and only after the bot has: until then the old one
// needs it, and a renewal token works once. It travels sealed to a key that only the new computer holds, and the
// old one forgets it only once it is kept there. Nothing is signed out at a service: that would end it for both.
import { z } from 'zod'
import { botLarkApps, botTelegramBots, type Bot } from '#shared/bot-types'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { BotMoveStepReply } from '#shared/rpc-contract/bot-move-step'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  createConnectLoginKey,
  openWithKey,
  sealToKey
} from '../../../../../cloud/packages/connector-contract/src/connect-login-seal'
import {
  GoogleAccountsOnMove,
  googleAccountsToMove,
  keepGoogleAccounts
} from '../../../google/google-account-move'
import { keepLarkApps, LarkAppOnMove, larkAppsToMove } from '../../../lark/lark-app-move'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import {
  forgetMovedTelegramBots,
  keepTelegramBots,
  TelegramBotOnMove,
  telegramBotsToMove
} from '../../../telegram/telegram-bot-move'
import { botToolRefreshesSettled } from '../../../bots/tool-oauth/bot-tool-oauth-tokens'
import { canSeal, Entry } from '../../../bots/tools/bot-tool-credential-envelope'
import {
  forgetBotToolEntries,
  keepBotToolEntries,
  readBotToolEntries
} from '../../../bots/tools/bot-tool-credentials-async'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'

/** A newer Orca may send kinds that this one doesn't know: it doesn't say that it kept them. */
const SignIns = lazyZodSchema(() =>
  z.object({
    tools: z.record(z.string(), Entry).optional(),
    telegram: z.array(TelegramBotOnMove).optional(),
    lark: z.array(LarkAppOnMove).optional(),
    google: GoogleAccountsOnMove.optional()
  })
)
type Apps = Pick<RuntimeBotsPart, 'records' | 'telegramHostLifecycle' | 'larkHostLifecycle'>

/** One answer takes 4 MiB, and sealed it is a third longer. */
const MAX_BYTES = 2_500_000

/** What is kept is named one by one: the old computer forgets nothing else. */
const TOOL = 'tool:'

/** By move, and only in memory: after a stop the new computer makes another one. */
const keys = new Map<string, { key: ReturnType<typeof createConnectLoginKey>; parts: string[] }>()

export function signInKey({ moveId }: BotMoveIdentity): BotMoveStepReply {
  if (!canSeal()) {
    return { key: null }
  }
  const key = createConnectLoginKey()
  keys.set(moveId, { key, parts: [] })
  return { key: key.publicKey }
}

/** `bot`: the record that stayed here. */
export async function sealSignIns(bot: Bot, key: string, apps: Apps): Promise<BotMoveStepReply> {
  const folder = botHomeFolder(bot)
  await botToolRefreshesSettled(folder)
  // Null where the app is off or its file can't be read: then it is connected again by hand.
  const telegram =
    botTelegramBots(bot).length > 0 ? await apps.telegramHostLifecycle?.startIfConfigured() : null
  const lark =
    botLarkApps(bot).length > 0 ? await apps.larkHostLifecycle?.startIfConfigured() : null
  const { entries, isWhole } = await readBotToolEntries(folder)
  const signIns: z.input<typeof SignIns> = {
    tools: entries,
    ...(telegram ? { telegram: await telegramBotsToMove(telegram, bot.id) } : {}),
    ...(lark ? { lark: await larkAppsToMove(lark, bot) } : {}),
    google: await googleAccountsToMove(bot)
  }
  const whole = JSON.stringify(signIns)
  const text =
    Buffer.byteLength(whole) <= MAX_BYTES
      ? whole
      : // Better without its past conversations than not at all.
        JSON.stringify({
          ...signIns,
          telegram: signIns.telegram?.map(({ credential }) => ({ credential })),
          lark: signIns.lark?.map(({ credential, link }) => ({ credential, link }))
        })
  return { sealed: sealToKey(key, text), isWhole }
}

/** `bot`: as it lives here. `part`: of the sealed text, as one message takes only so much. */
export async function keepSignIns(
  { moveId }: BotMoveIdentity,
  { sealed, part, of }: { sealed: string; part: number; of: number },
  bot: Bot,
  { records, telegramHostLifecycle, larkHostLifecycle }: Apps
): Promise<BotMoveStepReply> {
  const held = keys.get(moveId)
  if (!held) {
    return { reason: 'changed' }
  }
  held.parts[part] = sealed
  if (part < of - 1) {
    return { kept: [] }
  }
  const text = openWithKey(held.key, held.parts.join(''))
  const signIns = SignIns.safeParse(parseJsonOrNull(text ?? '')).data
  if (!signIns) {
    return { reason: 'changed' }
  }
  const kept: string[] = []
  if (signIns.tools) {
    await keepBotToolEntries(botHomeFolder(bot), signIns.tools)
    kept.push(...Object.keys(signIns.tools).map((id) => TOOL + id))
  }
  const { telegram, lark, google } = signIns
  const updateBot = records.update.bind(records)
  const hosts = [
    telegram && (await telegramHostLifecycle?.ensureStarted()),
    lark && (await larkHostLifecycle?.ensureStarted())
  ] as const
  if (telegram && hosts[0]?.status === 'ready') {
    await keepTelegramBots(hosts[0].host, updateBot, telegram)
    kept.push('telegram')
  }
  if (lark && hosts[1]?.status === 'ready') {
    await keepLarkApps(hosts[1].host, updateBot, lark)
    kept.push('lark')
  }
  if (google) {
    await keepGoogleAccounts(google, (edit) => updateBot(bot.id, edit))
  }
  keys.delete(moveId)
  // Where the app is off, the sign-in stays behind. One that couldn't start gets another try with all of it.
  return hosts.some((host) => host?.status === 'failed') ? { reason: 'busy' } : { kept }
}

export async function forgetSignIns(
  bot: Bot,
  kept: readonly string[],
  { telegramHostLifecycle, larkHostLifecycle }: Apps
): Promise<void> {
  const tools = kept.flatMap((each) => (each.startsWith(TOOL) ? [each.slice(TOOL.length)] : []))
  await forgetBotToolEntries(botHomeFolder(bot), tools)
  if (kept.includes('telegram')) {
    const host = await telegramHostLifecycle?.startIfConfigured()
    await (host && forgetMovedTelegramBots(host, bot.id))
  }
  if (kept.includes('lark')) {
    const host = await larkHostLifecycle?.startIfConfigured()
    await host?.forgetBot(bot.id)
  }
}
