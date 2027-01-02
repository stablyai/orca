import { primaryChanges, type SharedPrimaryEdit } from '#shared/bots/settings/bot-shared-primary'
import { sameBotAgentSetup } from '#shared/bots/settings/bot-agent-setup'
import { releaseFallbackHoldsOnAgentChange } from '#shared/bots/fallback/bot-fallback-holds'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { recordSeatEdits } from '../chats/bot-seat-edits'
import type { BotController, BotControllerDependencies } from './bot-controller'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { errorMessage } from '#shared/errors/error-message'
import { botHomeFolder, type BotHomeFilesystem } from '../workspaces/bot-home'
import { persistBotStore, requireBotStore, type BotStore } from './bot-controller-store'

type Change = { bot: Bot; next: Bot }
type Manifest = { bot: Bot; path: string; before: string; after: string }

async function prepareManifest(
  fs: BotHomeFilesystem,
  root: string,
  { bot, next }: Change
): Promise<Manifest> {
  const path = join(botHomeFolder(bot, root), 'bot.json')
  const before = await fs.readText(path)
  let record: unknown
  try {
    record = before && JSON.parse(before)
  } catch {
    record = null
  }
  if (!before || !isPlainRecord(record) || record.id !== bot.id || record.agent !== bot.agent) {
    throw new Error(`Cannot verify bot.json for ${bot.name}. Review its Home before trying again.`)
  }
  const after = `${JSON.stringify({ ...record, agent: next.agent }, null, 2)}\n`
  return { bot, path, before, after }
}

async function restoreRecords(store: BotStore, changes: Change[], issues: string[]) {
  const current = new Map(store.getBots().map((bot) => [bot.id, bot]))
  const undo: Bot[] = []
  for (const { bot, next } of changes) {
    const saved = current.get(bot.id)
    if (isDeepStrictEqual(saved, next)) {
      undo.push(bot)
    } else if (!isDeepStrictEqual(saved, bot)) {
      issues.push(`${bot.name}: kept a concurrent roster change`)
    }
  }
  if (undo.length) {
    store.saveBot(...undo)
  }
  await persistBotStore(store)
}

async function restoreHomes(
  fs: BotHomeFilesystem,
  store: BotStore,
  written: Manifest[],
  issues: string[]
) {
  for (const { bot, path, before, after } of written.toReversed()) {
    try {
      if ((await fs.readText(path)) === before) {
        continue
      }
      const current = store.getBots().find((entry) => entry.id === bot.id)
      if (
        current?.agent === bot.agent &&
        !current.deleting &&
        current.folder === bot.folder &&
        (await fs.replaceText(path, after, before))
      ) {
        continue
      }
    } catch {
      // Continue restoring other homes even when this one is no longer writable.
    }
    issues.push(`${bot.name}: bot.json could not be restored to ${bot.agent}`)
  }
}

/** Only the agent changes in Home. A rollback must never rewrite a later edit or recreate a folder. */
async function writeSharedPrimary(
  fs: BotHomeFilesystem,
  root: string,
  store: BotStore,
  changes: Change[]
): Promise<void> {
  const manifests: Manifest[] = []
  for (const change of changes) {
    if (change.bot.agent !== change.next.agent) {
      manifests.push(await prepareManifest(fs, root, change))
    }
  }
  const written: Manifest[] = []
  let saving = false
  try {
    for (const manifest of manifests) {
      written.push(manifest)
      if (!(await fs.replaceText(manifest.path, manifest.before, manifest.after))) {
        written.pop()
        throw new Error(`The Home of ${manifest.bot.name} changed. Review it and try again.`)
      }
    }
    const current = new Map(store.getBots().map((bot) => [bot.id, bot]))
    if (changes.some(({ bot }) => !isDeepStrictEqual(current.get(bot.id), bot))) {
      throw new Error('Bot settings changed. Review the list again.')
    }
    saving = true
    store.saveBot(...changes.map(({ next }) => next))
    await persistBotStore(store)
  } catch (error) {
    const issues: string[] = []
    if (saving) {
      try {
        await restoreRecords(store, changes, issues)
      } catch {
        issues.push(
          `Could not verify the saved roster for ${changes.map(({ bot }) => bot.name).join(', ')}`
        )
      }
    }
    await restoreHomes(fs, store, written, issues)
    if (issues.length) {
      throw new Error(`${errorMessage(error)} Recovery incomplete. ${issues.join('. ')}.`, {
        cause: error
      })
    }
    throw error
  }
}

export async function saveSharedPrimary(
  controller: BotController,
  deps: BotControllerDependencies,
  edit: SharedPrimaryEdit
) {
  const store = requireBotStore(deps.getStore())
  const changes = primaryChanges(controller.restingHere(), edit)
  if (!changes) {
    throw new Error('Bot settings changed. Review the list again.')
  }
  const saved = []
  for (const { bot, setup, follow } of changes) {
    const updated = applyBotUpdates(bot, {
      agent: setup.agent,
      launch: setup.launch ?? null
    })
    const next = releaseFallbackHoldsOnAgentChange(bot, updated)
    if (follow) {
      const { agent, launch } = bot
      next.beforeSharedPrimary = bot.beforeSharedPrimary ?? { agent, launch }
    }
    if (!sameBotAgentSetup(bot, next)) {
      next.launchRevision = (bot.launchRevision ?? 0) + 1
    }
    next.updatedAt = Date.now()
    saved.push({ bot, next })
  }
  await writeSharedPrimary(deps.filesystem, deps.botsRoot(), store, saved)
  for (const { bot, next } of saved) {
    recordSeatEdits(controller, bot, next)
    controller.shareRoles.botSaved(bot, next, () => persistBotStore(store))
  }
  deps.notifyBotsWritten(false)
  for (const { bot, next } of saved) {
    if (next.agent !== bot.agent) {
      deps.botAgentChanged?.(next)
    }
  }
  return saved
}
