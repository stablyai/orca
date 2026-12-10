// Applies migration handoff artifacts on import: archives Home Chat transcript, writes
// migration-handoff.md, appends a dated pointer line to MEMORY.md, and posts the handoff
// into the target bot's Home Chat idempotently.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_MIGRATION_HANDOFF_PATH,
  BOT_MIGRATION_STATE_PATH,
  BOT_MIGRATION_TRANSCRIPT_PATH,
  type BotMigrationBundleV1,
  type BotMigrationImportReport
} from '../../shared/bots/bot-migration-bundle'

const MAX_HOME_CHAT_HANDOFF_CHARS = 16_000

export type BotMigrationStateMarker = {
  bundleExportedAt: string
  sourceBotName: string
  handoffDigest: string | null
  handoffPosted: boolean
  memoryPointerLine: string | null
}

export async function readBotMigrationState(home: string): Promise<BotMigrationStateMarker | null> {
  const path = join(home, ...BOT_MIGRATION_STATE_PATH.split('/'))
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as Partial<BotMigrationStateMarker>
    if (
      typeof parsed.bundleExportedAt === 'string' &&
      typeof parsed.sourceBotName === 'string' &&
      typeof parsed.handoffPosted === 'boolean'
    ) {
      return {
        bundleExportedAt: parsed.bundleExportedAt,
        sourceBotName: parsed.sourceBotName,
        handoffDigest: typeof parsed.handoffDigest === 'string' ? parsed.handoffDigest : null,
        handoffPosted: parsed.handoffPosted,
        memoryPointerLine:
          typeof parsed.memoryPointerLine === 'string' ? parsed.memoryPointerLine : null
      }
    }
  } catch {
    return null
  }
  return null
}

export async function writeBotMigrationState(
  home: string,
  state: BotMigrationStateMarker
): Promise<void> {
  const path = join(home, ...BOT_MIGRATION_STATE_PATH.split('/'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

export function migrationMemoryPointerLine(bundle: BotMigrationBundleV1): string | null {
  const hasTranscript = Boolean(bundle.handoff?.homeChatTranscript?.trim())
  const hasSummary = Boolean(bundle.handoff?.summary?.trim())
  if (!hasTranscript && !hasSummary) {
    return null
  }
  const date = bundle.exportedAt.slice(0, 10)
  const source = bundle.handoff?.sourceHost ?? 'source Orca'
  const parts: string[] = []
  if (hasSummary) {
    parts.push(`handoff summary in ${BOT_MIGRATION_HANDOFF_PATH}`)
  }
  if (hasTranscript) {
    parts.push(`archived Home Chat transcript in ${BOT_MIGRATION_TRANSCRIPT_PATH}`)
  }
  return `- ${date}: Migrated from ${source}; ${parts.join(' and ')}.`
}

/** Appends the migration pointer line to MEMORY.md only if an equivalent pointer is not already present. */
export function appendMigrationMemoryPointer(
  existingMemory: string,
  pointerLine: string
): { content: string; appended: boolean } {
  const normalizedTarget = pointerLine.trim()
  const lines = existingMemory.replace(/\r\n?/g, '\n').split('\n')
  const alreadyPresent = lines.some((line) => line.trim() === normalizedTarget)
  if (alreadyPresent) {
    return { content: existingMemory, appended: false }
  }
  const trimmed = existingMemory.trimEnd()
  const next = trimmed ? `${trimmed}\n${normalizedTarget}\n` : `# Memory\n\n${normalizedTarget}\n`
  return { content: next, appended: true }
}

/** Formats the Migration Handoff message delivered into the new bot's Home Chat on the target. */
export function buildHomeChatHandoffMessage(bundle: BotMigrationBundleV1): string | null {
  const summary = bundle.handoff?.summary?.trim()
  const transcript = bundle.handoff?.homeChatTranscript?.trim()
  if (!summary && !transcript) {
    return null
  }
  const source = bundle.handoff?.sourceHost ?? 'another Orca host'
  const locations: string[] = []
  if (summary) {
    locations.push(`\`${BOT_MIGRATION_HANDOFF_PATH}\``)
  }
  if (transcript) {
    locations.push(`\`${BOT_MIGRATION_TRANSCRIPT_PATH}\``)
  }
  const body = summary ?? transcript!
  const clippedBody =
    body.length > MAX_HOME_CHAT_HANDOFF_CHARS
      ? `${body.slice(0, MAX_HOME_CHAT_HANDOFF_CHARS - 1)}…`
      : body
  return [
    `[Migration Handoff] You were migrated to this Orca host from ${source}.`,
    `Saved locally at ${locations.join(' and ')}. Review this handoff for your prior context and briefly confirm you are ready on this host.`,
    '',
    clippedBody
  ].join('\n')
}

export function handoffMessageDigest(message: string): string {
  return createHash('sha256').update(message).digest('hex')
}

export type ApplyBotMigrationHandoffInput = {
  bot: Bot
  home: string
  bundle: BotMigrationBundleV1
  noHandoff?: boolean
  hasHandoffBeenPosted?: (bot: Bot, message: string) => Promise<boolean>
  postHandoffToHomeChat?: (bot: Bot, message: string) => Promise<void>
}

/** Writes transcript/summary files, updates MEMORY.md once, and posts the handoff to Home Chat once. */
export async function applyBotMigrationHandoff(
  input: ApplyBotMigrationHandoffInput
): Promise<NonNullable<BotMigrationImportReport['migrated']['handoff']>> {
  const { bot, home, bundle } = input
  const existingState = await readBotMigrationState(home)
  const transcript = bundle.handoff?.homeChatTranscript?.trim() ?? ''
  const summary = bundle.handoff?.summary?.trim() ?? ''

  let transcriptArchived = false
  if (transcript) {
    const transcriptPath = join(home, ...BOT_MIGRATION_TRANSCRIPT_PATH.split('/'))
    await mkdir(dirname(transcriptPath), { recursive: true })
    await writeFile(transcriptPath, `${transcript}\n`, 'utf8')
    transcriptArchived = true
  }

  let summaryWritten = false
  if (summary) {
    const summaryPath = join(home, ...BOT_MIGRATION_HANDOFF_PATH.split('/'))
    await mkdir(dirname(summaryPath), { recursive: true })
    await writeFile(summaryPath, `${summary}\n`, 'utf8')
    summaryWritten = true
  }

  let memoryPointerAppended = false
  const pointerLine = migrationMemoryPointerLine(bundle)
  if (pointerLine) {
    const memoryPath = join(home, 'MEMORY.md')
    const currentMemory = await readFile(memoryPath, 'utf8').catch(() => '')
    const updated = appendMigrationMemoryPointer(currentMemory, pointerLine)
    if (updated.appended) {
      await writeFile(memoryPath, updated.content, 'utf8')
      memoryPointerAppended = true
    }
  }

  const handoffMessage = buildHomeChatHandoffMessage(bundle)
  const digest = handoffMessage ? handoffMessageDigest(handoffMessage) : null
  let postedToHomeChat = false
  let skippedReason: string | undefined

  if (input.noHandoff) {
    skippedReason = 'skipped (--no-handoff)'
  } else if (!handoffMessage || !digest) {
    skippedReason = 'bundle has no transcript or handoff summary'
  } else if (!input.postHandoffToHomeChat) {
    skippedReason = 'Home Chat delivery unavailable'
  } else {
    const alreadyPostedByMarker =
      existingState?.handoffPosted === true && existingState.handoffDigest === digest
    const alreadyPostedByChat = alreadyPostedByMarker
      ? true
      : Boolean(await input.hasHandoffBeenPosted?.(bot, handoffMessage).catch(() => false))
    if (alreadyPostedByChat) {
      skippedReason = 'already posted to Home Chat'
    } else {
      await input.postHandoffToHomeChat(bot, handoffMessage)
      postedToHomeChat = true
    }
  }

  await writeBotMigrationState(home, {
    bundleExportedAt: bundle.exportedAt,
    sourceBotName: bundle.bot.name,
    handoffDigest: digest,
    handoffPosted:
      postedToHomeChat ||
      (existingState?.handoffPosted === true && existingState.handoffDigest === digest),
    memoryPointerLine: pointerLine
  })

  return {
    transcriptArchived,
    summaryWritten,
    memoryPointerAppended,
    postedToHomeChat,
    ...(skippedReason ? { skippedReason } : {})
  }
}
