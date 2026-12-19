// Home Chat transcript formatting for Orca-to-Orca bot migration.
// Reads sessions through Orca's journal API, never raw DB rows.
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  redactMigrationText,
  rewriteLocalPaths,
  stripOrcaSystemPreambles,
  type LocalPathRewriteOptions
} from '../../shared/bots/bot-migration-sanitize'
import { describeToolInput } from '../../shared/native-chat/tools/native-chat-tool-summary'
import { isWordlessProviderFrameBlock } from '../../shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads-types'

export {
  buildMigrationHandoffSummary,
  type ActiveChatBrief,
  type MigrationHandoffSummaryInput
} from './bot-migration-handoff-summary'

const MAX_TRANSCRIPT_REPLY_BYTES = 512 * 1024
const MAX_TRANSCRIPT_SCAN_ROWS = 1000
const MAX_TOOL_LINE_CHARS = 180

export type TranscriptExchange = {
  role: 'owner' | 'bot' | 'system'
  text: string
  observedAt?: number
}

export type CleanedHomeChatTranscript = {
  markdown: string
  messageCount: number
  exchanges: TranscriptExchange[]
  rewrittenPathCount: number
  redactedSecretCount: number
  truncated?: boolean
}

/** Reads a bot's Home Chat items through Orca's structured session journal API (bounded, read-only). */
export async function readHomeChatJournalItems(
  journalReads: Pick<JournalSqlReads, 'continuationContext'>
): Promise<{ items: readonly AgentJournalRenderItem[]; truncated: boolean }> {
  const context = await journalReads.continuationContext({
    beforeFence: Number.MAX_SAFE_INTEGER,
    excludeSubmission: '',
    maxReplyBytes: MAX_TRANSCRIPT_REPLY_BYTES,
    excludeStatus: true,
    maxScanRows: MAX_TRANSCRIPT_SCAN_ROWS
  })
  return { items: context.items, truncated: Boolean(context.truncated) }
}

function formatOneLineToolSummary(
  name: string,
  input: unknown,
  pathOptions: LocalPathRewriteOptions
): { line: string; rewrittenPaths: number; redactedSecrets: number } {
  const rawSummary = describeToolInput(input).replace(/\s+/g, ' ').trim()
  const pathClean = rewriteLocalPaths(rawSummary, pathOptions)
  const secretClean = redactMigrationText(pathClean.text)
  const singleLine = secretClean.text.replace(/\s+/g, ' ').trim()
  const clipped =
    singleLine.length > MAX_TOOL_LINE_CHARS
      ? `${singleLine.slice(0, MAX_TOOL_LINE_CHARS - 1)}…`
      : singleLine
  return {
    line: clipped ? `- [tool] ${name}: ${clipped}` : `- [tool] ${name}`,
    rewrittenPaths: pathClean.replacements,
    redactedSecrets: secretClean.redactedCount
  }
}

function formatTimestamp(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) {
    return ''
  }
  return ` (${new Date(ms).toISOString()})`
}

function roleHeading(role: TranscriptExchange['role'], botName: string): string {
  if (role === 'owner') {
    return 'Owner'
  }
  if (role === 'bot') {
    return botName
  }
  return 'System'
}

/** Converts Home Chat journal render items into a cleaned, path-rewritten, secret-redacted Markdown transcript. */
export function formatHomeChatTranscript(input: {
  botName: string
  items: readonly AgentJournalRenderItem[]
  pathOptions?: LocalPathRewriteOptions
  exportedAt?: string
  truncated?: boolean
}): CleanedHomeChatTranscript {
  const pathOptions = input.pathOptions ?? {}
  const sections: string[] = []
  const exchanges: TranscriptExchange[] = []
  let rewrittenPathCount = 0
  let redactedSecretCount = 0
  let messageCount = 0

  for (const item of input.items) {
    const body = item.body
    if (body.kind === 'message') {
      if (body.role === 'reasoning') {
        continue
      }
      // Skip Orca's internal first-run kickoff prompt if it carries no real user exchange.
      if (body.origin === 'bot-created') {
        continue
      }

      const textParts: string[] = []
      const toolLines: string[] = []

      for (const block of body.blocks) {
        if (block.type === 'text') {
          if (isWordlessProviderFrameBlock(block)) {
            continue
          }
          if (block.text.trim()) {
            textParts.push(block.text)
          }
        } else if (block.type === 'tool-call') {
          const summary = formatOneLineToolSummary(block.name, block.input, pathOptions)
          rewrittenPathCount += summary.rewrittenPaths
          redactedSecretCount += summary.redactedSecrets
          toolLines.push(summary.line)
        } else if (block.type === 'image-ref') {
          textParts.push(`[image: ${block.alt ?? 'attachment omitted'}]`)
        }
      }

      const rawCombined = textParts.join('\n\n')
      const withoutPreamble =
        body.role === 'user' ? stripOrcaSystemPreambles(rawCombined) : rawCombined
      const pathClean = rewriteLocalPaths(withoutPreamble, pathOptions)
      rewrittenPathCount += pathClean.replacements
      const secretClean = redactMigrationText(pathClean.text)
      redactedSecretCount += secretClean.redactedCount
      const cleanedText = secretClean.text.trim()

      if (!cleanedText && toolLines.length === 0) {
        continue
      }

      const role: TranscriptExchange['role'] =
        body.role === 'user' ? 'owner' : body.role === 'assistant' ? 'bot' : 'system'
      messageCount += 1
      if (cleanedText) {
        exchanges.push({ role, text: cleanedText, observedAt: item.observedAt })
      }

      const heading = `### ${roleHeading(role, input.botName)}${formatTimestamp(item.observedAt)}`
      const chunk = [heading, ...(cleanedText ? [cleanedText] : []), ...toolLines].join('\n\n')
      sections.push(chunk)
      continue
    }

    if (body.kind === 'tool-call') {
      const summary = formatOneLineToolSummary(body.name, body.input, pathOptions)
      rewrittenPathCount += summary.rewrittenPaths
      redactedSecretCount += summary.redactedSecrets
      sections.push(summary.line)
      continue
    }

    if (body.kind === 'diff') {
      const pathClean = rewriteLocalPaths(body.path, pathOptions)
      rewrittenPathCount += pathClean.replacements
      sections.push(`- [diff] ${pathClean.text}`)
    }
  }

  if (sections.length === 0) {
    return {
      markdown: '',
      messageCount: 0,
      exchanges: [],
      rewrittenPathCount,
      redactedSecretCount
    }
  }

  const headerLines = [
    `# Archived Home Chat Transcript — ${input.botName}`,
    ...(input.exportedAt ? [`_Exported at ${input.exportedAt}_`] : []),
    ...(input.truncated
      ? ['_Note: Partial archive — Home Chat journal exceeded the export read limit._']
      : []),
    ''
  ]

  return {
    markdown: `${headerLines.join('\n')}\n${sections.join('\n\n')}\n`,
    messageCount,
    exchanges,
    rewrittenPathCount,
    redactedSecretCount,
    ...(input.truncated ? { truncated: true } : {})
  }
}
