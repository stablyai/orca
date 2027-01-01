import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { errorMessage } from '#shared/errors/error-message'
import { botHomeFolder, type BotHomeFilesystem } from '../workspaces/bot-home'
import { persistBotStore, type BotStore } from './bot-controller-store'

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
export async function writeSharedPrimary(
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
