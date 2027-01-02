// What Orca signed in to for a bot goes to its new computer, and only after the bot has: until then the old one
// needs it, and a renewal token works once. It travels sealed to a key that only the new computer holds, and the
// old one forgets it only once it is kept there. Nothing is signed out at a service: that would end it for both.
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { BotMoveStepReply } from '#shared/rpc-contract/bot-move-step'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  createConnectLoginKey,
  openWithKey,
  sealToKey
} from '../../../../cloud/packages/connector-contract/src/connect-login-seal'
import { botToolRefreshesSettled } from '../tool-oauth/bot-tool-oauth-tokens'
import { canSeal, Entry } from '../tools/bot-tool-credential-envelope'
import {
  forgetBotToolEntries,
  keepBotToolEntries,
  readBotToolEntries
} from '../tools/bot-tool-credentials-async'
import { botHomeFolder } from '../workspaces/bot-home'

/** A newer Orca may send kinds that this one doesn't know: it doesn't say that it kept them. */
const SignIns = lazyZodSchema(() => z.object({ tools: z.record(z.string(), Entry).optional() }))

/** What is kept is named one by one: the old computer forgets nothing else. */
const TOOL = 'tool:'

/** By move, and only in memory: after a stop the new computer makes another one. */
const keys = new Map<string, ReturnType<typeof createConnectLoginKey>>()

export function signInKey({ moveId }: BotMoveIdentity): BotMoveStepReply {
  if (!canSeal()) {
    return { key: null }
  }
  const key = createConnectLoginKey()
  keys.set(moveId, key)
  return { key: key.publicKey }
}

/** `bot`: the record that stayed here. */
export async function sealSignIns(bot: Bot, key: string): Promise<BotMoveStepReply> {
  const folder = botHomeFolder(bot)
  await botToolRefreshesSettled(folder)
  const { entries, isWhole } = await readBotToolEntries(folder)
  const signIns: z.input<typeof SignIns> = { tools: entries }
  return { sealed: sealToKey(key, JSON.stringify(signIns)), isWhole }
}

/** `bot`: as it lives here. */
export async function keepSignIns(
  { moveId }: BotMoveIdentity,
  sealed: string,
  bot: Bot
): Promise<BotMoveStepReply> {
  const key = keys.get(moveId)
  const signIns = SignIns.safeParse(key && parseJsonOrNull(openWithKey(key, sealed) ?? '')).data
  if (!signIns) {
    return { reason: 'changed' }
  }
  const kept: string[] = []
  if (signIns.tools) {
    await keepBotToolEntries(botHomeFolder(bot), signIns.tools)
    kept.push(...Object.keys(signIns.tools).map((id) => TOOL + id))
  }
  keys.delete(moveId)
  return { kept, isWhole: true }
}

export async function forgetSignIns(bot: Bot, kept: readonly string[]): Promise<void> {
  const tools = kept.flatMap((each) => (each.startsWith(TOOL) ? [each.slice(TOOL.length)] : []))
  await forgetBotToolEntries(botHomeFolder(bot), tools)
}
