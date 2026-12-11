import type {
  ChatExportEntry,
  ChatExportMetadata
} from '../../shared/agent-conversations/chat-export-contract'

function literal(text: string): string {
  let length = 3
  for (const run of text.matchAll(/`+/g)) {
    length = Math.max(length, run[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}text\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n`
}

function metadataLine(label: string, value: string): string {
  if (value.length > 4096) {
    throw new Error('Chat export metadata exceeds its supported size.')
  }
  return `**${label}**\n\n${literal(value)}\n`
}

export function chatExportMarkdownHeader(metadata: ChatExportMetadata, exportedAt: number): string {
  return [
    '# Orca chat transcript\n\n',
    metadataLine('Title', metadata.title ?? 'Untitled chat'),
    metadataLine('Orca session', metadata.orcaSessionId),
    metadataLine('Current chat', metadata.sessionId),
    metadataLine('Agent', metadata.agent),
    ...(metadata.bot ? [metadataLine('Bot', metadata.bot)] : []),
    `Created: ${new Date(metadata.createdAt).toISOString()}\n\n`,
    `Exported: ${new Date(exportedAt).toISOString()}\n\n`,
    'Retained history of the current chat, in journal order. Text is archived literally; ',
    'reasoning, system prompts, tool inputs/outputs and attachment bytes are omitted. ',
    'An Orca session ID follows its current /clear successor; deleted history is not recovered.\n\n',
    '---\n\n'
  ].join('')
}

export function chatExportMarkdownEntries(entries: readonly ChatExportEntry[]): string {
  return entries
    .map((entry) => {
      const at = new Date(entry.observedAt).toISOString()
      if (entry.kind === 'clear') {
        return `## Context cleared — ${at}\n\n`
      }
      if (entry.kind === 'tool') {
        return `## Tool — ${at}\n\n${metadataLine('Name', entry.name)}`
      }
      const blocks = entry.blocks.map((block) => {
        if (block.kind === 'text') {
          return `${literal(block.text)}\n`
        }
        return block.kind === 'tool'
          ? metadataLine('Tool', block.name)
          : '[Image attachment; bytes not exported]\n\n'
      })
      return `## ${entry.role === 'user' ? 'User' : 'Assistant'} — ${at}\n\n${blocks.join('')}`
    })
    .join('')
}
