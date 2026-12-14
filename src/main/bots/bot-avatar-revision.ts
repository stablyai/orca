import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  BOT_AVATAR_FILE,
  hasAvatarVariants,
  BOT_AVATAR_VARIANTS_PREFIX,
  type BotAvatarVariants,
  MAX_BOT_AVATAR_BYTES,
  isBotAvatarVariant,
  isBotAvatarImage,
  isUploadAvatar,
  parseBotAvatar,
  uploadAvatar
} from '../../shared/bot-avatar'
import { isAnimatedPng } from '../../shared/file-preview/raster-image-dimensions'
import { BotAvatarVariantsSchema } from '../../shared/rpc-contract/bot-avatar-params'
import type { Bot } from '../../shared/bot-types'
import { BotAvatarColorSchema } from '../../shared/bots/bot-avatar-color'
import { BotStoredOutfitSchema } from '../../shared/bots/bot-avatar-outfit'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { type BotHomeFilesystem, botHomeFolder, writeBotHome } from './bot-home'

type RevisionHomes = { filesystem: BotHomeFilesystem; botsRoot: () => string }
type Workspaces = () => readonly FolderWorkspace[]
type HomePicture = { bot: Bot; known: boolean; ownership: 'manifest' | 'workspace' | 'unreadable' }

const homePicture = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    agent: z.string(),
    members: z.array(z.unknown()),
    avatar: z.string().nullable(),
    avatarColor: BotAvatarColorSchema.nullable().optional(),
    avatarOutfit: BotStoredOutfitSchema.nullable().optional(),
    generatedOverMascot: z
      .string()
      .regex(/^mascot:[A-Z][0-9]+$/)
      .optional(),
    avatarRevision: z.number().int().nonnegative().optional(),
    avatarRevisionEpoch: z.uuid().optional()
  })
)

export async function readBotHomePicture(homes: RevisionHomes, bot: Bot): Promise<HomePicture> {
  const path = join(botHomeFolder(bot, homes.botsRoot()), 'bot.json')
  const text = await homes.filesystem.readText(path).catch(() => null)
  let record: unknown
  try {
    record = JSON.parse(text ?? 'null')
  } catch {
    record = null
  }
  const owner = record && typeof record === 'object' && 'id' in record ? record.id : undefined
  if (typeof owner === 'string' && owner !== bot.id) {
    throw new Error('bot_folder_not_owned')
  }
  const parsed = homePicture.safeParse(record)
  if (!parsed.success) {
    // An existing file that could not be read might identify a different owner.
    if (text === null && (await homes.filesystem.statFile(path))) {
      return { bot, known: false, ownership: 'unreadable' }
    }
    return { bot, known: false, ownership: owner === bot.id ? 'manifest' : 'workspace' }
  }
  const home = parsed.data
  const samePicture =
    home.avatar === bot.avatar &&
    (home.avatarColor === undefined || home.avatarColor === (bot.avatarColor ?? null)) &&
    (home.avatarOutfit === undefined || home.avatarOutfit === (bot.avatarOutfit ?? null))
  const revision = home.avatarRevision ?? 0
  const profileRevision = bot.avatarRevision ?? 0
  if (
    (home.avatarRevisionEpoch !== undefined && home.avatarRevision === undefined) ||
    (!home.avatarRevisionEpoch && bot.avatarRevisionEpoch) ||
    (home.avatarRevisionEpoch === bot.avatarRevisionEpoch &&
      !samePicture &&
      (home.avatarRevision === undefined || revision === profileRevision))
  ) {
    return { bot, known: false, ownership: 'manifest' }
  }
  if (home.avatarRevisionEpoch === bot.avatarRevisionEpoch && revision <= profileRevision) {
    return { bot, known: true, ownership: 'manifest' }
  }
  return {
    known: true,
    ownership: 'manifest',
    bot: {
      ...bot,
      avatar: home.avatar,
      avatarRevision: revision,
      avatarRevisionEpoch: home.avatarRevisionEpoch,
      avatarColor: home.avatarColor === undefined ? bot.avatarColor : home.avatarColor,
      avatarOutfit: home.avatarOutfit === undefined ? bot.avatarOutfit : home.avatarOutfit,
      generatedOverMascot: home.generatedOverMascot
    }
  }
}

export function knownBotPicture(home: HomePicture): Bot {
  if (!home.known) {
    throw new Error('bot_avatar_home_unreadable')
  }
  return home.bot
}

/** Explicit choices may restart a damaged revision history in the bot's registered home. */
export function botForManualPicture(
  homes: RevisionHomes,
  home: HomePicture,
  workspaces: Workspaces
): Bot {
  if (home.known) {
    return home.bot
  }
  const bot = home.bot
  if (home.ownership === 'unreadable') {
    throw new Error('bot_avatar_home_unreadable')
  }
  if (home.ownership === 'workspace') {
    const folder = botHomeFolder(bot, homes.botsRoot())
    const workspace = workspaces().find((w) => w.id === bot.folderWorkspaceId)
    if (
      !workspace ||
      workspace.connectionId ||
      normalizeRuntimePathForComparison(workspace.folderPath) !==
        normalizeRuntimePathForComparison(folder)
    ) {
      throw new Error('bot_folder_not_owned')
    }
  }
  return { ...bot, avatarRevisionEpoch: randomUUID(), generatedOverMascot: undefined }
}

function pictureVersion(png: Uint8Array, extra: string): string {
  const hash = createHash('sha256').update(png).update(extra).digest('hex').slice(0, 16)
  return uploadAvatar(extra ? BOT_AVATAR_VARIANTS_PREFIX + hash : hash)
}

// Shared members can read the bot's home. Keep metadata and uncropped originals outside it.
// Hash the id so even an imported id cannot determine a path.
function variantsPrefix(bot: Bot): string {
  return `.avatar-variants-${createHash('sha256').update(bot.id).digest('hex')}-`
}

// One file per picture version, so the previous one survives until bot.json names the next.
function variantsPath(homes: RevisionHomes, bot: Bot, avatar: string | null): string {
  const version = createHash('sha256')
    .update(avatar ?? '')
    .digest('hex')
    .slice(0, 16)
  return join(homes.botsRoot(), `${variantsPrefix(bot)}${version}.json`)
}

/** Removes the bot's companions except the one its saved picture names; none with `keepCurrent` false. */
export async function removeBotAvatarVariants(
  homes: RevisionHomes,
  bot: Bot,
  keepCurrent = false
): Promise<void> {
  const prefix = variantsPrefix(bot)
  const keep =
    keepCurrent && hasAvatarVariants(bot.avatar) ? variantsPath(homes, bot, bot.avatar) : null
  const names = await homes.filesystem.listNames(homes.botsRoot())
  for (const name of names) {
    const path = join(homes.botsRoot(), name)
    if (name.startsWith(prefix) && path !== keep) {
      await homes.filesystem.removeFile(path)
    }
  }
}

/** After bot.json is saved: a failure leaves stale files for the next picture write or delete. */
export async function pruneBotAvatarVariants(homes: RevisionHomes, bot: Bot): Promise<void> {
  await removeBotAvatarVariants(homes, bot, true).catch(() => undefined)
}

// Never hand the renderer a URL or arbitrary media.
function encodeVariants(png: Uint8Array, variants?: BotAvatarVariants): string {
  if (!variants?.idle && !variants?.working) {
    return ''
  }
  let size = png.byteLength
  for (const image of [variants.idle, variants.working]) {
    if (!image) {
      continue
    }
    const bytes = Buffer.from(image, 'base64')
    size += bytes.length
    if (
      !isBotAvatarVariant(bytes) ||
      bytes.toString('base64') !== image ||
      size > MAX_BOT_AVATAR_BYTES
    ) {
      throw new Error('bot_avatar_invalid')
    }
  }
  return JSON.stringify({ idle: variants.idle, working: variants.working })
}

/** A missing, damaged or out-of-date companion must not break the ordinary still. */
export async function readBotAvatarVariants(
  homes: RevisionHomes,
  bot: Bot,
  png: Uint8Array
): Promise<BotAvatarVariants | undefined> {
  if (!hasAvatarVariants(bot.avatar)) {
    return undefined
  }
  const path = variantsPath(homes, bot, bot.avatar)
  try {
    const stat = await homes.filesystem.statFile(path)
    if (!stat || stat.size > Math.ceil(MAX_BOT_AVATAR_BYTES / 3) * 4 + 64) {
      return undefined
    }
    const extra = await homes.filesystem.readText(path)
    if (extra && pictureVersion(png, extra) === bot.avatar) {
      const variants = BotAvatarVariantsSchema.parse(JSON.parse(extra))
      if (encodeVariants(png, variants) === extra) {
        return variants
      }
    }
  } catch {
    // A still-only client can replace the PNG without ever writing the companion.
  }
  return undefined
}

export async function readBotAvatarImage(homes: RevisionHomes, bot: Bot): Promise<Buffer | null> {
  return isUploadAvatar(bot.avatar)
    ? homes.filesystem.readBytes(join(botHomeFolder(bot, homes.botsRoot()), BOT_AVATAR_FILE))
    : null
}

export type BotAvatarWriteOptions = [
  expectedAvatarRevision?: number,
  expectedAvatarEpoch?: string,
  variants?: BotAvatarVariants
]

export async function writeBotAvatarImage(
  homes: RevisionHomes,
  bot: Bot,
  png: Uint8Array,
  workspaces: Workspaces,
  ...[expectedAvatarRevision, expectedAvatarEpoch, variants]: BotAvatarWriteOptions
): Promise<Bot> {
  if (!isBotAvatarImage(png) || isAnimatedPng(png)) {
    throw new Error('bot_avatar_invalid')
  }
  const folder = botHomeFolder(bot, homes.botsRoot())
  const home = await readBotHomePicture(homes, bot)
  const current =
    expectedAvatarRevision === undefined
      ? botForManualPicture(homes, home, workspaces)
      : knownBotPicture(home)
  const revision = current.avatarRevision ?? 0
  if (
    expectedAvatarRevision !== undefined &&
    (expectedAvatarRevision !== revision || expectedAvatarEpoch !== current.avatarRevisionEpoch)
  ) {
    throw new Error('bot_avatar_changed')
  }
  const extra = encodeVariants(png, variants)
  const next: Bot = {
    ...current,
    avatar: pictureVersion(png, extra),
    avatarRevision: revision + 1,
    updatedAt: Date.now()
  }
  if (
    expectedAvatarRevision !== undefined &&
    current.avatar &&
    parseBotAvatar(current.avatar)?.kind === 'mascot'
  ) {
    next.generatedOverMascot = current.avatar
  } else {
    delete next.generatedOverMascot
  }
  if (extra) {
    await homes.filesystem.replaceBytes(variantsPath(homes, bot, next.avatar), Buffer.from(extra))
  }
  await homes.filesystem.replaceBytes(join(folder, BOT_AVATAR_FILE), png)
  await writeBotHome(homes.filesystem, folder, next)
  await pruneBotAvatarVariants(homes, next)
  return next
}
