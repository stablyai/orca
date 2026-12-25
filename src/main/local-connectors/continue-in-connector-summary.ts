// Zero-token, zero-latency summary builder for anchor cards when continuing a native Bot chat in IM.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionConversationOutline } from '../../shared/agent-session/view/messages/agent-session-conversation-outline'
import { deriveNativeChatRowContent } from '../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { withoutSentImagePromptMarkers } from '../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

export const CONTINUE_IN_CONNECTOR_TITLE_MAX_CHARS = 80
export const CONTINUE_IN_CONNECTOR_SNIPPET_MAX_CHARS = 420

export type NativeChatSummary = {
  title: string
  snippet: string
  snippetRole: 'assistant' | 'user' | 'empty'
}

export type NativeChatSummaryJournalReader = {
  conversationOutline?: (budgetBytes: number) => Promise<AgentSessionConversationOutline>
  recentItems?: () => Promise<
    readonly { body: { kind: string } & Partial<AgentJournalMessageItem> }[]
  >
}

function normalizeInlineText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function clipWithEllipsis(text: string, maxChars: number): string {
  const normalized = normalizeInlineText(text)
  if (!normalized) {
    return ''
  }
  if (normalized.length <= maxChars) {
    return normalized
  }
  return `${sliceAtCodeUnitLimit(normalized, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function extractMessageText(item: Partial<AgentJournalMessageItem>): string {
  if (!Array.isArray(item.blocks) || item.blocks.length === 0) {
    return ''
  }
  const blocks =
    item.role === 'user'
      ? withoutSentImagePromptMarkers({ role: 'user', blocks: item.blocks })
      : item.blocks
  return normalizeInlineText(deriveNativeChatRowContent(blocks).markdown)
}

function fallbackTitle(botName: string, prompt?: string): string {
  const firstLine = prompt ? normalizeInlineText(prompt).split('\n')[0]?.trim() : ''
  if (firstLine) {
    return clipWithEllipsis(firstLine, CONTINUE_IN_CONNECTOR_TITLE_MAX_CHARS)
  }
  return clipWithEllipsis(`${botName} chat`, CONTINUE_IN_CONNECTOR_TITLE_MAX_CHARS)
}

function readLatestFromItems(
  items: readonly { body: { kind: string } & Partial<AgentJournalMessageItem> }[]
): { assistant: string; user: string } {
  let assistant = ''
  let user = ''
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const body = items[i]?.body
    if (!body || body.kind !== 'message') {
      continue
    }
    if (!assistant && body.role === 'assistant') {
      assistant = extractMessageText(body)
    } else if (!user && body.role === 'user' && !body.from && !body.origin) {
      user = extractMessageText(body)
    }
    if (assistant && user) {
      break
    }
  }
  return { assistant, user }
}

async function readJournalSummaryFallback(
  readJournal: (() => Promise<NativeChatSummaryJournalReader | null>) | undefined,
  initial: { assistantText: string; userText: string }
): Promise<{ assistantText: string; userText: string }> {
  let { assistantText, userText } = initial
  const journal = await readJournal?.().catch(() => null)
  if (!journal) {
    return { assistantText, userText }
  }
  if (journal.recentItems) {
    const items = await journal.recentItems().catch(() => [])
    const latest = readLatestFromItems(items)
    if (latest.assistant.length > assistantText.length) {
      assistantText = latest.assistant
    }
    if (!userText && latest.user) {
      userText = latest.user
    }
  }
  if (!assistantText && journal.conversationOutline) {
    const outline = await journal.conversationOutline(8_192).catch(() => null)
    for (let i = (outline?.entries.length ?? 0) - 1; i >= 0; i -= 1) {
      const entry = outline?.entries[i]
      if (!assistantText && entry?.reply?.trim()) {
        assistantText = entry.reply.trim()
      }
      if (!userText && entry?.preview?.trim()) {
        userText = entry.preview.trim()
      }
      if (assistantText && userText) {
        break
      }
    }
  }
  return { assistantText, userText }
}

/**
 * Extracts a deterministic summary (title + latest assistant reply, falling back to latest user prompt)
 * directly from the session record / local journal with zero LLM calls.
 */
export async function buildNativeChatSummary(input: {
  botName: string
  record?: Pick<AgentSessionConversationView, 'conversationName' | 'lastTurn'> | null
  readJournal?: () => Promise<NativeChatSummaryJournalReader | null>
}): Promise<NativeChatSummary> {
  const { botName, record, readJournal } = input
  let assistantText = record?.lastTurn?.reply?.trim() ?? ''
  let userText = record?.lastTurn?.prompt?.trim() ?? ''

  if (!assistantText || assistantText.length < CONTINUE_IN_CONNECTOR_SNIPPET_MAX_CHARS) {
    ;({ assistantText, userText } = await readJournalSummaryFallback(readJournal, {
      assistantText,
      userText
    }))
  }

  const rawTitle = record?.conversationName?.trim()
  const title = rawTitle
    ? clipWithEllipsis(rawTitle, CONTINUE_IN_CONNECTOR_TITLE_MAX_CHARS)
    : fallbackTitle(botName, userText)

  if (assistantText) {
    return {
      title,
      snippet: clipWithEllipsis(assistantText, CONTINUE_IN_CONNECTOR_SNIPPET_MAX_CHARS),
      snippetRole: 'assistant'
    }
  }
  if (userText) {
    return {
      title,
      snippet: clipWithEllipsis(userText, CONTINUE_IN_CONNECTOR_SNIPPET_MAX_CHARS),
      snippetRole: 'user'
    }
  }
  return { title, snippet: '', snippetRole: 'empty' }
}

/** Concise Step 1 anchor card body shown in the owner DM timeline. */
export function formatAnchorCardMarkdown(botName: string, summary: NativeChatSummary): string {
  return [
    `**${summary.title}**`,
    `Continued from Orca desktop with **${botName}**. Open this message's thread to keep the conversation going.`
  ].join('\n\n')
}

/** Concise Step 2 opening thread message posted via `reply_in_thread: true`. */
export function formatAnchorThreadOpeningMarkdown(summary: NativeChatSummary): string {
  if (!summary.snippet) {
    return 'Desktop chat linked to this topic. Reply here to continue — messages stay in sync with Orca.'
  }
  const heading = summary.snippetRole === 'assistant' ? 'Latest assistant reply:' : 'Latest prompt:'
  return `${heading}\n\n${summary.snippet}\n\nReply in this thread to continue.`
}
