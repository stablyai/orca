// What a moving bot has in files of its own beside its home: what it found and dismissed, how its memory
// changed, its team, and its webhooks with the calls it took.
import { z } from 'zod'
import { BotMemoryHistoryRowSchema } from '#shared/bots/soul-memory/bot-memory-history'
import { BotTeamSchema } from '#shared/bots/sharing/bot-share-role'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { BotLookSchema, type BotLookAroundStore } from '../look-around/bot-look-around-store'
import type { BotMemoryRecord } from '../soul-memory/bot-memory-record'
import { BotSalvageSchema, type BotSalvageStore } from '../soul-memory/bot-memory-salvage-store'
import type { BotShareRoles } from '../team-share/bot-share-roles'

/** Each by its own file's schema: one entry it can't read would cost every bot here theirs. */
export const MovedFiles = lazyZodSchema(() =>
  z.strictObject({
    look: BotLookSchema,
    memory: z.array(BotMemoryHistoryRowSchema),
    salvage: BotSalvageSchema,
    team: BotTeamSchema.optional(),
    /** `webhooks.takes` knows them. */
    webhooks: z.unknown().optional()
  })
)
type MovedFiles = z.infer<typeof MovedFiles>

export type FileStores = {
  lookAround: Pick<BotLookAroundStore, 'get' | 'update' | 'flushed'>
  memory: Pick<BotMemoryRecord, 'history' | 'historyMoved'>
  salvage: Pick<BotSalvageStore, 'get' | 'putMoved'>
  shareRoles: Pick<BotShareRoles, 'teamOf' | 'saveTeams'>
  /** Null on a host without Orca Cloud. */
  webhooks: {
    moving: (botId: string) => unknown
    /** False for what a newer Orca sent. */
    takes: (sent: unknown) => boolean
    /** `home`: the bot's folder here. */
    putMoved: (sent: unknown, home: string) => void
  } | null
}

export async function movingFiles(stores: FileStores, botId: string): Promise<MovedFiles> {
  return {
    look: stores.lookAround.get(botId),
    memory: await stores.memory.history(botId),
    salvage: await stores.salvage.get(botId),
    team: stores.shareRoles.teamOf(botId),
    webhooks: stores.webhooks?.moving(botId)
  }
}

/** Safe to repeat. What it returns brings the webhooks, whose calls start at once: they need the bot and
 *  its automations. */
export async function filesHere(
  stores: FileStores,
  botId: string,
  files: MovedFiles,
  home: string
): Promise<() => void> {
  stores.lookAround.update(botId, () => ({ state: files.look, result: undefined }))
  await stores.lookAround.flushed()
  await stores.memory.historyMoved(botId, files.memory)
  await stores.salvage.putMoved(botId, files.salvage)
  if (files.team) {
    // Before the bot: a share through a team this computer doesn't know gives nothing.
    await stores.shareRoles.saveTeams(new Map([[botId, files.team]]), botId)
  }
  const { webhooks } = files
  return () => {
    if (webhooks) {
      stores.webhooks?.putMoved(webhooks, home)
    }
  }
}
