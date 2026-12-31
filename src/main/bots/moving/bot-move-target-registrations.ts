// What the new bot gets again beside its home, chats and rows: its scheduled automations (turned
// off until the bot is started) and its look-around record, each listed in the unpack's record so undo takes it back.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type * as z from 'zod'
import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  BotMoveAutomationsSchema,
  botMoveAutomationInput,
  botMoveAutomationTarget
} from './bot-move-automations'
import { BotMoveLookAroundSchema, withBotMoveLookAround } from './bot-move-look-around'
import type { BotMoveUnpacking } from './bot-move-target-state'

export async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(JSON.parse(await readFile(path, 'utf8')))
}

/** Null when the package has no such record. */
async function readOptionalJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  return readJson(path, schema).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
}

/** Read and checked with the package's other records, before anything changes. Absent in a
 *  package from the first builds, which left these to the owner. */
export async function readBotMoveRegistrations(staging: string) {
  return {
    automations:
      (await readOptionalJson(
        join(staging, 'record', 'automations.json'),
        BotMoveAutomationsSchema
      )) ?? [],
    lookAround: await readOptionalJson(
      join(staging, 'record', 'look-around.json'),
      BotMoveLookAroundSchema
    )
  }
}

/** Answers the schedules the bot's start may turn on. */
export async function layBotMoveRegistrations(
  runtime: OrcaRuntimeService,
  registrations: Awaited<ReturnType<typeof readBotMoveRegistrations>>,
  to: {
    bot: Bot
    moveId: string
    chatIds: Record<string, string>
    done: BotMoveUnpacking
    record: (change: Partial<BotMoveUnpacking>) => Promise<void>
  }
): Promise<string[]> {
  const turnOn: string[] = []
  for (const [index, automation] of registrations.automations.entries()) {
    const made = await runtime.parts.commands.automations.create(
      botMoveAutomationInput(automation, { ...to, index })
    )
    await to.record({ automationIds: [...(to.done.automationIds ?? []), made.id] })
    runtime.parts.host.requireStore().updateAutomation(made.id, {
      bot: botMoveAutomationTarget(automation, to.bot.id, to.chatIds)
    })
    if (automation.turnOn) {
      turnOn.push(made.id)
    }
  }
  const lookAround = registrations.lookAround
  if (lookAround) {
    await to.record({ lookAround: true })
    runtime.parts.bots.lookAround.update(to.bot.id, (current) => ({
      state: withBotMoveLookAround(current, lookAround),
      result: undefined
    }))
  }
  return turnOn
}

/** Each step is safe to repeat. */
export async function undoBotMoveRegistrations(
  runtime: OrcaRuntimeService,
  bot: Bot,
  done: BotMoveUnpacking
): Promise<void> {
  if (done.lookAround) {
    runtime.parts.bots.lookAround.forget(bot.id)
  }
  const listed = new Set(
    runtime.parts.commands.automations.list().map((automation) => automation.id)
  )
  for (const id of (done.automationIds ?? []).filter((entry) => listed.has(entry))) {
    await runtime.parts.commands.automations.delete(id)
  }
}
