// Idempotent per-project bot ensure for trusted local apps.
// Looks up strictly by (appId, externalKey), never by title or folder, and never overwrites user edits.
import { join } from 'node:path'
import { BOT_AVATAR_FILE, uploadAvatar } from '#shared/bot-avatar'
import { BOT_NAME_MAX_LENGTH, BotNameSchema, type Bot, type BotAgent } from '#shared/bot-types'
import { botFolderName } from '#shared/bots/folders/bot-folder-name'
import type { BotExternalBinding, BotPresetLoadReceipt } from '#shared/bots/bot-trusted-app'
import type { BotControllerDependencies } from './core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from './core/bot-controller-store'
import { botHomeFolder, writeBotHome } from './workspaces/bot-home'
import { makeBotsHome } from './core/bot-home-allocation'
import { newBotRecord } from './create/bot-new-record'
import type { LoadedBotPresetBundle } from './bot-preset-bundle'
export { readBotPresetReceipt } from './bot-preset-receipt'
import { readBotPresetReceipt, writeBotPresetHomeFiles } from './bot-preset-receipt'

export type EnsureTrustedAppBotInput = {
  appId: string
  externalKey: string
  projectId?: string
  projectName?: string
  name?: string
  agent?: BotAgent
  preset?: LoadedBotPresetBundle | null
}

export type EnsureTrustedAppBotResult = {
  bot: Bot
  created: boolean
  loaded: BotPresetLoadReceipt | null
}

function normalizeDerivedName(raw: string): string {
  return raw
    .replace(/[\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Picks `requested` when free (case-insensitive), otherwise appends ` 2`, ` 3`, ... within the name cap. */
export function freeUniqueBotName(bots: readonly { name: string }[], requested: string): string {
  const cleaned = normalizeDerivedName(requested)
  const trimmed = cleaned.slice(0, BOT_NAME_MAX_LENGTH).trim() || 'Project bot'
  const used = new Set(bots.map((entry) => entry.name.toLowerCase()))
  if (!used.has(trimmed.toLowerCase())) {
    return trimmed
  }
  for (let suffix = 2; ; suffix += 1) {
    const tag = ` ${suffix}`
    const base = trimmed.slice(0, Math.max(1, BOT_NAME_MAX_LENGTH - tag.length)).trimEnd()
    const candidate = `${base}${tag}`
    if (!used.has(candidate.toLowerCase())) {
      return candidate
    }
  }
}

export function findBotByExternalBinding(
  bots: readonly Bot[],
  appId: string,
  externalKey: string
): Bot | undefined {
  return bots.find(
    (entry) =>
      entry.externalBinding?.appId === appId && entry.externalBinding?.externalKey === externalKey
  )
}

/** Must run inside `BotController.serialize` so concurrent ensure calls cannot double-create. */
export async function ensureTrustedAppBotInQueue(
  deps: Pick<
    BotControllerDependencies,
    'botsRoot' | 'filesystem' | 'createFolderWorkspace' | 'notifyBotsWritten'
  >,
  store: BotStore,
  input: EnsureTrustedAppBotInput,
  pendingPersistIds?: Set<string>
): Promise<EnsureTrustedAppBotResult> {
  const existing = findBotByExternalBinding(store.getBots(), input.appId, input.externalKey)
  if (existing) {
    if (pendingPersistIds?.has(existing.id)) {
      await persistBotStore(store)
      deps.notifyBotsWritten(true)
      pendingPersistIds.delete(existing.id)
    }
    const home = botHomeFolder(existing, deps.botsRoot())
    const loaded = await readBotPresetReceipt(deps.filesystem, home)
    return { bot: existing, created: false, loaded }
  }

  const now = Date.now()
  const desiredName =
    input.name !== undefined
      ? BotNameSchema.parse(input.name)
      : input.preset?.manifest.displayName ||
        normalizeDerivedName(input.projectName ?? '') ||
        normalizeDerivedName(input.externalKey)
  const name = BotNameSchema.parse(
    freeUniqueBotName(store.getBotsIncludingPending?.() ?? store.getBots(), desiredName)
  )
  const preset = input.preset ?? null
  const binding: BotExternalBinding = {
    appId: input.appId,
    externalKey: input.externalKey,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.projectName ? { projectName: input.projectName } : {}),
    ...(preset
      ? {
          presetId: preset.manifest.presetId,
          presetVersion: preset.manifest.version,
          presetDigest: preset.digest
        }
      : {}),
    boundAt: now
  }

  const baseDraft = newBotRecord(
    {
      name,
      ...(input.agent ? { agent: input.agent } : {})
    },
    now
  )
  // Preset-configured bots already have their full SOUL.md & SYSTEM.md; skip generic first-run rewrite rules.
  const { firstRun: _skipFirstRun, ...withoutFirstRun } = baseDraft
  const draft: Omit<Bot, 'folder' | 'folderWorkspaceId'> = {
    ...(preset ? withoutFirstRun : baseDraft),
    ...(preset?.avatar
      ? {
          avatar: uploadAvatar(preset.avatar.sha256.slice(0, 16)),
          avatarRevision: 1
        }
      : {}),
    externalBinding: binding
  }

  const slug = botFolderName(name)
  let appliedReceipt: BotPresetLoadReceipt | null = null
  const homeRecord = await makeBotsHome(
    deps,
    store,
    slug,
    name,
    draft.agent,
    async (homePath, folder) => {
      const botForHome: Bot = { ...draft, folder, folderWorkspaceId: '' }
      await writeBotHome(deps.filesystem, homePath, botForHome, preset?.soul.text)
      if (preset?.avatar) {
        await deps.filesystem.writeBytes(join(homePath, BOT_AVATAR_FILE), preset.avatar.bytes)
      }
      if (preset) {
        appliedReceipt = await writeBotPresetHomeFiles(deps.filesystem, homePath, preset, now)
      }
    }
  )

  const bot: Bot = { ...draft, ...homeRecord }
  store.saveBot(bot)
  pendingPersistIds?.add(bot.id)
  await persistBotStore(store)
  deps.notifyBotsWritten(true)
  pendingPersistIds?.delete(bot.id)
  return { bot, created: true, loaded: appliedReceipt }
}

/** Controller-bound trusted-app operations, serialized through the bot controller queue. */
export function botTrustedAppOps(
  getDeps: () => Pick<
    BotControllerDependencies,
    'getStore' | 'botsRoot' | 'filesystem' | 'createFolderWorkspace' | 'notifyBotsWritten'
  >,
  serialize: <T>(work: () => Promise<T>) => Promise<T>
) {
  const pendingPersistIds = new Set<string>()
  return {
    ensure: (input: EnsureTrustedAppBotInput): Promise<EnsureTrustedAppBotResult> =>
      serialize(() => {
        const deps = getDeps()
        return ensureTrustedAppBotInQueue(
          deps,
          requireBotStore(deps.getStore()),
          input,
          pendingPersistIds
        )
      }),
    readPresetReceipt: (bot: Pick<Bot, 'folder'>): Promise<BotPresetLoadReceipt | null> => {
      const deps = getDeps()
      return readBotPresetReceipt(deps.filesystem, botHomeFolder(bot, deps.botsRoot()))
    }
  }
}
