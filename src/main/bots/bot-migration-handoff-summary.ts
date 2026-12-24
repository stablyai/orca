// Deterministic Migration Handoff Summary generator for Orca-to-Orca bot migration.
import { LOOK_AROUND_EVERY_LABELS, type BotLookAround } from '../../shared/bots/bot-look-around'
import type {
  BotMigrationAutomation,
  BotMigrationItem,
  BotMigrationSecretRequirement,
  BotMigrationTool,
  BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import {
  redactMigrationText,
  rewriteLocalPaths,
  type LocalPathRewriteOptions
} from '../../shared/bots/bot-migration-sanitize'
import type { CleanedHomeChatTranscript, TranscriptExchange } from './bot-migration-transcript'

const MAX_RECAP_EXCHANGES = 8
const MAX_RECAP_EXCERPT_CHARS = 280

function roleHeading(role: TranscriptExchange['role'], botName: string): string {
  if (role === 'owner') {
    return 'Owner'
  }
  if (role === 'bot') {
    return botName
  }
  return 'System'
}

function oneLineExcerpt(text: string, maxChars = MAX_RECAP_EXCERPT_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= maxChars) {
    return flat
  }
  return `${flat.slice(0, maxChars - 1)}…`
}

export type ActiveChatBrief = {
  title: string | null
  lastAsked: string | null
  home: boolean
}

export type MigrationHandoffSummaryInput = {
  botName: string
  agent: string
  exportedAt: string
  sourceHost?: string
  sourcePlatform?: string
  transcript: CleanedHomeChatTranscript
  openItems: readonly BotMigrationItem[]
  activeChats?: readonly ActiveChatBrief[]
  automations: readonly BotMigrationAutomation[]
  lookAround?: Pick<BotLookAround, 'on' | 'every' | 'weekdaysOnly' | 'focus'> | null
  tools: readonly BotMigrationTool[]
  secretsRequired: readonly BotMigrationSecretRequirement[]
  warnings: readonly BotMigrationWarning[]
  pathOptions?: LocalPathRewriteOptions
}

/** Deterministically generates a Markdown Migration Handoff Summary from exported bot state. */
export function buildMigrationHandoffSummary(input: MigrationHandoffSummaryInput): string {
  const pathOptions = input.pathOptions ?? {}
  const cleanText = (raw: string): string =>
    redactMigrationText(rewriteLocalPaths(raw, pathOptions).text).text

  const lines: string[] = [
    `# Migration Handoff — ${input.botName}`,
    '',
    `Migrated from **${input.sourceHost ?? 'source Orca'}** (${input.sourcePlatform ?? process.platform}) on ${input.exportedAt.slice(0, 10)}.`,
    '',
    '## Recent Conversation Recap',
    ''
  ]

  if (input.transcript.exchanges.length > 0) {
    const recent = input.transcript.exchanges.slice(-MAX_RECAP_EXCHANGES)
    const partialNote = input.transcript.truncated
      ? ' (partial archive — journal read limit reached)'
      : ''
    lines.push(
      `Archived ${input.transcript.messageCount} message(s) from the source Home Chat in \`memory/archive/migrated-home-chat.md\`${partialNote}. Most recent exchanges:`,
      ''
    )
    for (const entry of recent) {
      const speaker = roleHeading(entry.role, input.botName)
      lines.push(`- **${speaker}:** ${oneLineExcerpt(entry.text)}`)
    }
  } else if (input.transcript.markdown.trim()) {
    const partialNote = input.transcript.truncated
      ? ' (partial archive — journal read limit reached)'
      : ''
    lines.push(
      `Archived ${input.transcript.messageCount} message(s) (tool activity only, no text excerpts) in \`memory/archive/migrated-home-chat.md\`${partialNote}.`
    )
  } else {
    lines.push('No prior Home Chat messages were available on the source host.')
  }

  lines.push('', '## Active Threads & Open Items', '')
  const sideChats = (input.activeChats ?? []).filter((chat) => !chat.home)
  if (input.openItems.length === 0 && sideChats.length === 0) {
    lines.push('No open items or active side threads at export time.')
  } else {
    if (input.openItems.length > 0) {
      lines.push('### Open Items', '')
      for (const item of input.openItems) {
        const waitSuffix = item.waitNote ? ` — waiting on: ${cleanText(item.waitNote)}` : ''
        lines.push(
          `- **#${item.sourceNumber}** [${item.status}] ${cleanText(item.title)}${waitSuffix}`
        )
        if (item.description) {
          lines.push(`  - ${oneLineExcerpt(cleanText(item.description), 200)}`)
        }
      }
      lines.push('')
    }
    if (sideChats.length > 0) {
      lines.push('### Active Side Threads', '')
      for (const chat of sideChats.slice(0, 10)) {
        const label = chat.title ? cleanText(chat.title) : 'Untitled thread'
        const asked = chat.lastAsked
          ? ` — last ask: ${oneLineExcerpt(cleanText(chat.lastAsked), 140)}`
          : ''
        lines.push(`- ${label}${asked}`)
      }
      lines.push('')
    }
  }

  lines.push('## Automations & Schedules', '')
  if (input.automations.length === 0 && !input.lookAround) {
    lines.push('No recurring automations or Look Around schedules configured.')
  } else {
    for (const automation of input.automations) {
      const state = automation.portable
        ? automation.enabled
          ? 'portable (imported paused by default)'
          : 'portable (paused)'
        : `not carried over (${automation.nonPortableReasons.join('; ')})`
      lines.push(
        `- **${cleanText(automation.name)}** — \`${automation.rrule}\` (${automation.timezone}) — ${state}`
      )
    }
    if (input.lookAround) {
      const cadence = LOOK_AROUND_EVERY_LABELS[input.lookAround.every]
      const days = input.lookAround.weekdaysOnly ? 'weekdays only' : 'every day'
      const focus = input.lookAround.focus.trim()
        ? `; focus: "${cleanText(input.lookAround.focus.trim())}"`
        : ''
      lines.push(
        `- **Look Around** — ${cadence}, ${days}${focus} — imported paused on target (was ${input.lookAround.on ? 'on' : 'off'})`
      )
    }
  }

  lines.push('', '## Environment Notes', '')
  lines.push(
    `- **Source host:** ${input.sourceHost ?? 'unknown'} (${input.sourcePlatform ?? process.platform})`
  )
  lines.push(`- **Agent:** ${input.agent}`)
  lines.push(
    '- **Paths that will differ:** Local absolute paths from the source machine were rewritten to `<BOT_HOME>`, `<ORCA_WORKTREE>`, `<ORCA_DEV_WT>`, and `<HOME>`. Check local repository/worktree paths on this host before running commands.'
  )

  const connectors = input.secretsRequired.filter((entry) => entry.scope === 'connector')
  if (connectors.length > 0) {
    lines.push('- **Connectors to re-sign on target:**')
    for (const connector of connectors) {
      lines.push(`  - ${connector.target}: ${connector.names.join(', ')}`)
    }
  } else {
    lines.push('- **Connectors to re-sign on target:** None recorded.')
  }

  const mcpSecrets = input.secretsRequired.filter((entry) => entry.scope === 'mcp-tool')
  if (mcpSecrets.length > 0) {
    lines.push('- **MCP tools requiring credentials/env on target:**')
    for (const tool of mcpSecrets) {
      lines.push(`  - ${tool.target}: ${tool.names.join(', ')}`)
    }
  }

  if (input.transcript.redactedSecretCount > 0) {
    lines.push(
      `- **Redaction:** ${input.transcript.redactedSecretCount} secret/pairing-code redaction(s) applied while exporting the transcript.`
    )
  }

  const skippedFiles = input.warnings.filter((warning) => warning.kind === 'file')
  if (skippedFiles.length > 0) {
    lines.push(
      `- **Skipped files/folders (${skippedFiles.length}):** ${skippedFiles
        .slice(0, 10)
        .map((w) => `\`${w.name}\` (${w.reason})`)
        .join(', ')}${skippedFiles.length > 10 ? ', …' : ''}`
    )
  }

  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`
}
