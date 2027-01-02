// What Orca signed in to for a bot goes to its new computer, and only after the bot has: until then the old one
// needs it, and a renewal token works once. It travels sealed to a key that only the new computer holds, and the
// old one forgets it only once it is kept there. Nothing is signed out at a service: that would end it for both.
import { z } from 'zod'
import { botLarkApps, botTelegramBots, type Bot } from '#shared/bot-types'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { BotMoveStepReply, MovingChatApp } from '#shared/rpc-contract/bot-move-step'
import { getSecretStore } from '#shared/secure-storage/secret-store'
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
import {
  forgetMovedLarkApps,
  keepLarkApps,
  LarkAppOnMove,
  larkAppsToMove
} from '../../../lark/lark-app-move'
import type { RuntimeBotsPart } from '../../agent-session/runtime-bots-part'
import {
  forgetMovedTelegramBots,
  keepTelegramBots,
  TelegramBotOnMove,
  telegramBotsToMove
} from '../../../telegram/telegram-bot-move'
import { botToolRefreshesSettled } from '../../../bots/tool-oauth/bot-tool-oauth-tokens'
import { endBotToolSignIns } from '../../../bots/tool-oauth/bot-tool-sign-in-flows'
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

type EnsureStarted = (options: { ifConfigured: boolean }) => Promise<{ status: string }>

/** One answer takes 4 MiB, and sealed it is a third longer. */
const MAX_BYTES = 2_500_000

/** What is kept is named one by one: the old computer forgets nothing else. */
const TOOL = 'tool:'
const TELEGRAM = 'telegram:'
const LARK = 'lark:'

/** By move, and only in memory: after a stop the new computer makes another one. */
const keys = new Map<string, { key: ReturnType<typeof createConnectLoginKey>; parts: string[] }>()

/** Whether all of them can be locked away here. Google and the chat apps would else be saved as plain text. */
export const canKeepSignIns = (): boolean =>
  canSeal() && getSecretStore().isEncryptionAvailable('electron-sync')

/** The chat apps that are switched off here: no sign-in of theirs leaves or arrives. */
export async function chatAppsOff(apps: Omit<Apps, 'records'>): Promise<MovingChatApp[]> {
  const isOff = async (host: { ensureStarted: EnsureStarted } | null) =>
    !host || (await host.ensureStarted({ ifConfigured: true })).status === 'off'
  const [telegram, lark] = await Promise.all([
    isOff(apps.telegramHostLifecycle),
    isOff(apps.larkHostLifecycle)
  ])
  return [...(telegram ? ['telegram' as const] : []), ...(lark ? ['lark' as const] : [])]
}

export function signInKey({ moveId }: BotMoveIdentity): BotMoveStepReply {
  if (!canKeepSignIns()) {
    return { key: null }
  }
  const key = createConnectLoginKey()
  keys.set(moveId, { key, parts: [] })
  return { key: key.publicKey }
}

/** `bot`: the record that stayed here. */
export async function sealSignIns(bot: Bot, key: string, apps: Apps): Promise<BotMoveStepReply> {
  const folder = botHomeFolder(bot)
  // One that is still open would end in a sign-in that only this computer has, and then forgets.
  endBotToolSignIns(folder)
  await botToolRefreshesSettled(folder)
  // Where the app is off, its sign-in stays here. One that can't start now is asked for again.
  const asked = { ifConfigured: true }
  const hosts = [
    botTelegramBots(bot).length > 0
      ? await apps.telegramHostLifecycle?.ensureStarted(asked)
      : undefined,
    botLarkApps(bot).length > 0 ? await apps.larkHostLifecycle?.ensureStarted(asked) : undefined
  ] as const
  const { entries, isWhole } = await readBotToolEntries(folder)
  const google = await googleAccountsToMove(bot)
  const write = async (isBrief: boolean) => {
    const [telegram, lark] = hosts
    const signIns: z.input<typeof SignIns> = {
      tools: entries,
      telegram:
        telegram?.status === 'ready'
          ? await telegramBotsToMove(telegram.host, bot.id, isBrief)
          : undefined,
      lark: lark?.status === 'ready' ? await larkAppsToMove(lark.host, bot, isBrief) : undefined,
      google
    }
    return JSON.stringify(signIns)
  }
  const whole = await write(false)
  // Better without its past conversations than not at all.
  const text = Buffer.byteLength(whole) <= MAX_BYTES ? whole : await write(true)
  return {
    sealed: sealToKey(key, text),
    isWhole: isWhole && !hosts.some((host) => host?.status === 'failed')
  }
}

/** `bot`: as it lives here. `part`: of the sealed text, as one message takes only so much. */
export async function keepSignIns(
  { moveId }: BotMoveIdentity,
  { sealed, part, of }: { sealed: string; part: number; of: number },
  bot: Bot,
  { records, telegramHostLifecycle, larkHostLifecycle }: Apps
): Promise<BotMoveStepReply> {
  const held = keys.get(moveId)
  if (!held || part !== held.parts.length || !canKeepSignIns()) {
    return { reason: 'changed' }
  }
  held.parts.push(sealed)
  if (part < of - 1) {
    return { kept: [], isWhole: false }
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
    const its = await keepTelegramBots(hosts[0].host, updateBot, bot, telegram)
    kept.push(...its.map((id) => TELEGRAM + id))
  }
  if (lark && hosts[1]?.status === 'ready') {
    const its = await keepLarkApps(hosts[1].host, updateBot, bot, lark)
    kept.push(...its.map((id) => LARK + id))
  }
  if (google) {
    await keepGoogleAccounts(google, bot, (edit) => updateBot(bot.id, edit))
  }
  // The old computer forgets what it hears of, so the bot's settings have to be on disk first.
  await records.written()
  keys.delete(moveId)
  // Where the app is off, its sign-in stays behind. One that couldn't start gets another try.
  return { kept, isWhole: !hosts.some((host) => host?.status === 'failed') }
}

export async function forgetSignIns(
  bot: Bot,
  kept: readonly string[],
  { telegramHostLifecycle, larkHostLifecycle }: Apps
): Promise<void> {
  const its = (kind: string) =>
    kept.flatMap((each) => (each.startsWith(kind) ? [each.slice(kind.length)] : []))
  await forgetBotToolEntries(botHomeFolder(bot), its(TOOL))
  if (telegramHostLifecycle && its(TELEGRAM).length > 0) {
    await forgetMovedTelegramBots(telegramHostLifecycle, bot.id, its(TELEGRAM))
  }
  if (larkHostLifecycle && its(LARK).length > 0) {
    await forgetMovedLarkApps(larkHostLifecycle, bot.id, its(LARK))
  }
}
