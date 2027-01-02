// What a moving bot has in files of its own beside its home: what it found and dismissed, how its memory
// changed, its team, and its webhooks with the calls it took.
import { z } from 'zod'
import { BotMemoryHistoryRowSchema } from '#shared/bots/soul-memory/bot-memory-history'
import { BotTeamSchema } from '#shared/bots/sharing/bot-share-role'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { EMPTY_BOT_LOOK } from '../look-around/bot-look-around-state'
import { BotLookSchema, type BotLookAroundStore } from '../look-around/bot-look-around-store'
import type { BotMemoryRecord } from '../soul-memory/bot-memory-record'
import { BotFolderRefused } from './bot-move-folder'
import { BotSalvageSchema, type BotSalvageStore } from '../soul-memory/bot-memory-salvage-store'
import type { BotShareRoles } from '../team-share/bot-share-roles'

/** Each by its own file's schema: one entry it can't read would cost every bot here theirs. */
export const MovedFiles = lazyZodSchema(() =>
  z.strictObject({
    look: BotLookSchema,
    memory: z.array(BotMemoryHistoryRowSchema),
    salvage: BotSalvageSchema,
    team: BotTeamSchema.optional(),
    /** `webhooks.refusal` knows them. */
    webhooks: z.unknown().optional()
  })
)
type MovedFiles = z.infer<typeof MovedFiles>

export type FileStores = {
  lookAround: Pick<BotLookAroundStore, 'get' | 'update' | 'flushed' | 'assertRead'>
  memory: Pick<BotMemoryRecord, 'history' | 'historyMoved'>
  salvage: Pick<BotSalvageStore, 'get' | 'putMoved' | 'assertReadable'>
  shareRoles: Pick<BotShareRoles, 'teamOf' | 'saveTeams' | 'readable'>
  /** The automations whose hook takes calls for every bot here; each is then given to one of theirs. */
  sharedHooks: () => Promise<ReadonlySet<string>>
  /** Null on a host without Orca Cloud. */
  webhooks: {
    /** Null while this computer can't read them, as when it is signed out of Orca Cloud. `waits`: a call
     *  that would stay behind has to run first. */
    moving: (
      botId: string,
      listening: ReadonlySet<string>
    ) => { hooks: readonly unknown[] } | 'waits' | null
    /** Why this computer can't take them. */
    refusal: (botId: string, sent: unknown) => 'needs-update' | 'invalid' | null
    /** Nothing acts on them until the bot is here. `home`: its folder. */
    putMoved: (sent: unknown, home: string, moveId: string) => void
    /** The bot is here now. */
    arrived: () => void
  } | null
}

/** What can't be read counts as empty elsewhere. Here that would lose it. */
async function assertRead({ lookAround, salvage, shareRoles }: FileStores): Promise<void> {
  lookAround.assertRead()
  await salvage.assertReadable()
  if (!shareRoles.readable()) {
    throw new Error('bot_team_unreadable')
  }
}

/** What goes to a new owner: what it remembers, and its team. */
export async function movingFilesForNewOwner(
  stores: FileStores,
  botId: string
): Promise<MovedFiles> {
  await assertRead(stores)
  return {
    look: EMPTY_BOT_LOOK,
    memory: await stores.memory.history(botId),
    salvage: await stores.salvage.get(botId),
    team: stores.shareRoles.teamOf(botId)
  }
}

/** `listening`: its automations that a webhook starts. */
export async function movingFiles(
  stores: FileStores,
  botId: string,
  listening: ReadonlySet<string>
): Promise<MovedFiles> {
  // A call that isn't given to a bot yet may be this one's.
  const shared = listening.size ? await stores.sharedHooks() : []
  const webhooks = stores.webhooks?.moving(botId, new Set([...listening, ...shared]))
  if (listening.size && !webhooks) {
    throw new BotFolderRefused('invalid', 'webhooks')
  }
  if (webhooks === 'waits') {
    throw new BotFolderRefused('changed', 'webhooks')
  }
  await assertRead(stores)
  return {
    look: stores.lookAround.get(botId),
    memory: await stores.memory.history(botId),
    salvage: await stores.salvage.get(botId),
    team: stores.shareRoles.teamOf(botId),
    webhooks: webhooks?.hooks.length ? webhooks : undefined
  }
}

export async function checkMovedFiles(
  stores: FileStores,
  botId: string,
  { webhooks }: MovedFiles
): Promise<void> {
  if (webhooks) {
    const refusal = stores.webhooks ? stores.webhooks.refusal(botId, webhooks) : 'invalid'
    if (refusal) {
      throw new BotFolderRefused(refusal, 'webhooks')
    }
  }
  await assertRead(stores)
}

/** Safe to repeat until the bot is here. */
export async function filesHere(
  stores: FileStores,
  botId: string,
  files: MovedFiles,
  home: string,
  moveId: string
): Promise<void> {
  // Again, as Orca may have started anew since the check, or without Orca Cloud: each file has the other
  // bots' entries too, and the package is deleted once the bot is here.
  await checkMovedFiles(stores, botId, files)
  stores.lookAround.update(botId, () => ({ state: files.look, result: undefined }))
  await stores.lookAround.flushed()
  await stores.memory.historyMoved(botId, files.memory)
  await stores.salvage.putMoved(botId, files.salvage)
  // Before the bot: a share through a team this computer doesn't know gives nothing. Without one too: a team
  // that an earlier stay left here would be offered the bot again.
  await stores.shareRoles.saveTeams(new Map([[botId, files.team ?? null]]), botId)
  if (files.webhooks) {
    stores.webhooks?.putMoved(files.webhooks, home, moveId)
  }
}
