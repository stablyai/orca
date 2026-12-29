// Persisted preset receipt creation, exclusive home-folder writing, reading, and preamble formatting.
import { join } from 'node:path'
import {
  BOT_HOME_PRESET_RECEIPT_FILE,
  BOT_HOME_SYSTEM_FILE,
  BotPresetLoadReceiptSchema,
  type BotPresetLoadReceipt
} from '#shared/bots/bot-trusted-app'
import type { BotHomeFilesystem } from './workspaces/bot-home'
import { BotPresetError, type LoadedBotPresetBundle } from './bot-preset-bundle'

export function buildPresetReceipt(
  bundle: LoadedBotPresetBundle,
  status: 'applied' | 'preserved',
  loadedAt: number,
  preservedUserData: boolean
): BotPresetLoadReceipt {
  const workers: BotPresetLoadReceipt['workers'] = {}
  for (const [role, worker] of Object.entries(bundle.workers)) {
    workers[role] = {
      file: worker.file,
      ...(worker.scope ? { scope: worker.scope } : {}),
      skills: [...worker.skills],
      sha256: worker.sha256
    }
  }
  return {
    presetId: bundle.manifest.presetId,
    version: bundle.manifest.version,
    displayName: bundle.manifest.displayName,
    digest: bundle.digest,
    status,
    loadedAt,
    avatar: bundle.avatar
      ? {
          path: bundle.avatar.path,
          sha256: bundle.avatar.sha256,
          width: bundle.avatar.width,
          height: bundle.avatar.height,
          bytes: bundle.avatar.bytes.byteLength
        }
      : null,
    files: { ...bundle.files },
    workers,
    preservedUserData
  }
}

/** Writes preset files into a newly allocated bot home using exclusive writes (never overwrites user edits). */
export async function writeBotPresetHomeFiles(
  fs: BotHomeFilesystem,
  homeFolder: string,
  bundle: LoadedBotPresetBundle,
  loadedAt: number
): Promise<BotPresetLoadReceipt> {
  if (bundle.system) {
    const wroteSystem = await fs.writeText(
      join(homeFolder, BOT_HOME_SYSTEM_FILE),
      bundle.system.text,
      {
        exclusive: true
      }
    )
    if (!wroteSystem) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset target "${BOT_HOME_SYSTEM_FILE}" already exists in the bot home.`
      )
    }
  }
  for (const worker of Object.values(bundle.workers)) {
    const target = join(homeFolder, ...worker.file.split('/'))
    await fs.makeDirectory(join(target, '..'))
    const wroteWorker = await fs.writeText(target, worker.text, { exclusive: true })
    if (!wroteWorker) {
      throw new BotPresetError(
        'bot_preset_invalid',
        `Preset worker target "${worker.file}" already exists in the bot home.`
      )
    }
  }
  const receipt = buildPresetReceipt(bundle, 'applied', loadedAt, false)
  const wroteReceipt = await fs.writeText(
    join(homeFolder, BOT_HOME_PRESET_RECEIPT_FILE),
    `${JSON.stringify(receipt, null, 2)}\n`,
    { exclusive: true }
  )
  if (!wroteReceipt) {
    throw new BotPresetError(
      'bot_preset_invalid',
      `Preset receipt "${BOT_HOME_PRESET_RECEIPT_FILE}" could not be written without colliding with an existing file.`
    )
  }
  return receipt
}

/** Reads the persisted preset receipt from a bot's home folder; marks status as `preserved` for idempotent queries. */
export async function readBotPresetReceipt(
  fs: Pick<BotHomeFilesystem, 'readText'>,
  homeFolder: string
): Promise<BotPresetLoadReceipt | null> {
  const raw = await fs.readText(join(homeFolder, BOT_HOME_PRESET_RECEIPT_FILE))
  if (!raw) {
    return null
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    return null
  }
  const parsed = BotPresetLoadReceiptSchema.safeParse(parsedJson)
  if (!parsed.success) {
    return null
  }
  return {
    ...parsed.data,
    status: 'preserved',
    preservedUserData: true
  }
}

/** Compact Markdown index of preset worker templates for bot session preamble injection. */
export function formatPresetWorkerTemplatesIndex(receipt: BotPresetLoadReceipt): string | null {
  const entries = Object.entries(receipt.workers)
  if (entries.length === 0) {
    return null
  }
  const lines = entries
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, worker]) => {
      const parts = [
        `\`${worker.file}\``,
        ...(worker.scope ? [`scope: ${worker.scope}`] : []),
        ...(worker.skills.length > 0 ? [`skills: ${worker.skills.join(', ')}`] : [])
      ]
      return `- **${role}**: ${parts.join(' | ')}`
    })
  return `Preset \`${receipt.presetId}@${receipt.version}\` worker templates in your home folder:\n${lines.join('\n')}`
}

const SYSTEM_UPDATED = {
  person:
    "[Your SYSTEM.md was updated; this replaces your earlier system rules. They rank below the user's current request.]",
  other:
    "[Your SYSTEM.md was updated; this replaces your earlier system rules. They rank below your owner's requests.]"
}

/** A changed SYSTEM.md as a resumed chat hears of it on its next turn. */
export function botSystemUpdateText(
  system: string | null | undefined,
  personTurn: boolean
): string {
  return `${SYSTEM_UPDATED[personTurn ? 'person' : 'other']}\n\n${system?.trim() || '(empty)'}`
}

/** A changed preset worker-template index as a resumed chat hears of it on its next turn. */
export function botWorkerTemplatesUpdateText(workerTemplates: string | null | undefined): string {
  return `[Your preset worker templates were updated.]\n\n${workerTemplates?.trim() || '(none)'}`
}
