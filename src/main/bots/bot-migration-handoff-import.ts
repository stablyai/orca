// Applies migration handoff artifacts on import: archives Home Chat transcript, writes
// migration-handoff.md, appends a dated pointer line to MEMORY.md, and posts the handoff
// into the target bot's Home Chat idempotently.
import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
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
  summaryPath?: string
  transcriptPath?: string
}

export async function readBotMigrationState(home: string): Promise<BotMigrationStateMarker | null> {
  const path = join(home, ...BOT_MIGRATION_STATE_PATH.split('/'))
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (!raw) {
    return null
  }
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') {
      return null
    }
    const parsed: Record<string, unknown> = Object.fromEntries(Object.entries(value))
    if (
      typeof parsed.bundleExportedAt === 'string' &&
      typeof parsed.sourceBotName === 'string' &&
      typeof parsed.handoffPosted === 'boolean'
    ) {
      const memoryPointerLine =
        typeof parsed.memoryPointerLine === 'string' ? parsed.memoryPointerLine : null
      return {
        bundleExportedAt: parsed.bundleExportedAt,
        sourceBotName: parsed.sourceBotName,
        handoffDigest: typeof parsed.handoffDigest === 'string' ? parsed.handoffDigest : null,
        handoffPosted: parsed.handoffPosted,
        memoryPointerLine,
        summaryPath: readArtifactPath(
          parsed.summaryPath,
          memoryPointerLine,
          BOT_MIGRATION_HANDOFF_PATH
        ),
        transcriptPath: readArtifactPath(
          parsed.transcriptPath,
          memoryPointerLine,
          BOT_MIGRATION_TRANSCRIPT_PATH
        )
      }
    }
  } catch {
    return null
  }
  return null
}

function readArtifactPath(
  savedPath: unknown,
  pointer: string | null,
  defaultPath: string
): string | undefined {
  const stem = defaultPath.slice(0, -3)
  const valid = (path: string) =>
    path === defaultPath ||
    (path.startsWith(`${stem}-`) && /^\d+\.md$/.test(path.slice(stem.length + 1)))
  if (typeof savedPath === 'string' && valid(savedPath)) {
    return savedPath
  }
  return pointer
    ?.split(' ')
    .map((word) => word.replace(/\.$/, ''))
    .find(valid)
}

export async function writeBotMigrationState(
  home: string,
  state: BotMigrationStateMarker
): Promise<void> {
  const path = join(home, ...BOT_MIGRATION_STATE_PATH.split('/'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

async function chooseNonCollidingPath(home: string, defaultRelPath: string): Promise<string> {
  const exists = async (rel: string) =>
    access(join(home, ...rel.split('/')))
      .then(() => true)
      .catch(() => false)
  if (!(await exists(defaultRelPath))) {
    return defaultRelPath
  }
  const dot = defaultRelPath.lastIndexOf('.')
  const stem = dot === -1 ? defaultRelPath : defaultRelPath.slice(0, dot)
  const ext = dot === -1 ? '' : defaultRelPath.slice(dot)
  for (let n = 2; n <= 99; n += 1) {
    const candidate = `${stem}-${n}${ext}`
    if (!(await exists(candidate))) {
      return candidate
    }
  }
  return `${stem}-${Date.now()}${ext}`
}

export function migrationMemoryPointerLine(
  bundle: BotMigrationBundleV1,
  paths?: { summaryPath?: string; transcriptPath?: string }
): string | null {
  const hasTranscript = Boolean(bundle.handoff?.homeChatTranscript?.trim())
  const hasSummary = Boolean(bundle.handoff?.summary?.trim())
  if (!hasTranscript && !hasSummary) {
    return null
  }
  const date = bundle.exportedAt.slice(0, 10)
  const source = bundle.handoff?.sourceHost ?? 'source Orca'
  const parts: string[] = []
  if (hasSummary) {
    parts.push(`handoff summary in ${paths?.summaryPath ?? BOT_MIGRATION_HANDOFF_PATH}`)
  }
  if (hasTranscript) {
    parts.push(
      `archived Home Chat transcript in ${paths?.transcriptPath ?? BOT_MIGRATION_TRANSCRIPT_PATH}`
    )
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
export function buildHomeChatHandoffMessage(
  bundle: BotMigrationBundleV1,
  paths?: { summaryPath?: string; transcriptPath?: string }
): string | null {
  const summary = bundle.handoff?.summary?.trim()
  const transcript = bundle.handoff?.homeChatTranscript?.trim()
  if (!summary && !transcript) {
    return null
  }
  const source = bundle.handoff?.sourceHost ?? 'another Orca host'
  const locations: string[] = []
  if (summary) {
    locations.push(`\`${paths?.summaryPath ?? BOT_MIGRATION_HANDOFF_PATH}\``)
  }
  if (transcript) {
    locations.push(`\`${paths?.transcriptPath ?? BOT_MIGRATION_TRANSCRIPT_PATH}\``)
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

/** Applies handoff content when present, or persists migration identity alone when handoff is absent. */
export async function applyOrRecordBotMigrationHandoff(
  input: ApplyBotMigrationHandoffInput
): Promise<BotMigrationImportReport['migrated']['handoff']> {
  const hasHandoff = Boolean(
    input.bundle.handoff?.homeChatTranscript?.trim() || input.bundle.handoff?.summary?.trim()
  )
  if (hasHandoff) {
    return applyBotMigrationHandoff(input)
  }
  await writeBotMigrationState(input.home, {
    bundleExportedAt: input.bundle.exportedAt,
    sourceBotName: input.bundle.bot.name,
    handoffDigest: null,
    handoffPosted: false,
    memoryPointerLine: null
  })
  return undefined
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

  const isSameBundleReimport =
    existingState?.bundleExportedAt === bundle.exportedAt &&
    existingState?.sourceBotName === bundle.bot.name
  const priorArtifacts = isSameBundleReimport ? existingState : null

  let transcriptArchived = false
  let chosenTranscriptRel: string = BOT_MIGRATION_TRANSCRIPT_PATH
  if (transcript) {
    chosenTranscriptRel =
      priorArtifacts?.transcriptPath ??
      (await chooseNonCollidingPath(home, BOT_MIGRATION_TRANSCRIPT_PATH))
    const transcriptPath = join(home, ...chosenTranscriptRel.split('/'))
    await mkdir(dirname(transcriptPath), { recursive: true })
    await writeFile(transcriptPath, `${transcript}\n`, 'utf8')
    transcriptArchived = true
  }

  let summaryWritten = false
  let chosenSummaryRel: string = BOT_MIGRATION_HANDOFF_PATH
  if (summary) {
    chosenSummaryRel =
      priorArtifacts?.summaryPath ??
      (await chooseNonCollidingPath(home, BOT_MIGRATION_HANDOFF_PATH))
    const summaryPath = join(home, ...chosenSummaryRel.split('/'))
    await mkdir(dirname(summaryPath), { recursive: true })
    await writeFile(summaryPath, `${summary}\n`, 'utf8')
    summaryWritten = true
  }

  const chosenPaths = { summaryPath: chosenSummaryRel, transcriptPath: chosenTranscriptRel }
  let memoryPointerAppended = false
  const pointerLine = migrationMemoryPointerLine(bundle, chosenPaths)
  if (pointerLine) {
    const memoryPath = join(home, 'MEMORY.md')
    const currentMemory = await readFile(memoryPath, 'utf8').catch(() => '')
    const updated = appendMigrationMemoryPointer(currentMemory, pointerLine)
    if (updated.appended) {
      await writeFile(memoryPath, updated.content, 'utf8')
      memoryPointerAppended = true
    }
  }

  const handoffMessage = buildHomeChatHandoffMessage(bundle, chosenPaths)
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
    memoryPointerLine: pointerLine,
    ...(transcriptArchived ? { transcriptPath: chosenTranscriptRel } : {}),
    ...(summaryWritten ? { summaryPath: chosenSummaryRel } : {})
  })

  return {
    transcriptArchived,
    summaryWritten,
    memoryPointerAppended,
    postedToHomeChat,
    ...(skippedReason ? { skippedReason } : {})
  }
}
