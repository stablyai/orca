// What a moved chat's journal holds that its agent's transcript doesn't: Orca's own cards (item
// notes, automation and tool cards, workers started) and who sent the messages Orca delivered
// (another bot, a connector, an automation run). The new chat's history is rebuilt from the
// transcript, so these are carried as text and kept as one read-only Orca note in the new chat.
// Uploads a message names (files and images the owner attached) move into the new bot's home,
// since the new computer's upload store keeps only files its own chats name.
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionAttachmentReferences } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'

/** The new bot's home folder that holds the moved chats' uploads, one folder per upload. */
export const BOT_MOVE_ATTACHMENTS_FOLDER = 'moved-attachments'

const MAX_TEXT = 500
// The note shows the newest lines; a longer chat names how many earlier ones it leaves out.
const MAX_NOTE_LINES = 300

export const BotMoveChatJournalSchema = lazyZodSchema(() =>
  z.object({
    entries: z.array(z.object({ at: z.number(), text: z.string().max(2000) })).max(20_000),
    /** Upload ids the chat's messages name; their files are in the package's home. */
    uploads: z.array(z.string().regex(/^[0-9a-f-]{36}$/)).max(10_000)
  })
)
export type BotMoveChatJournal = z.infer<typeof BotMoveChatJournalSchema>

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT)}…` : flat
}

function senderNames(senders: readonly { name: string | null }[]): string {
  return senders.map((sender) => sender.name ?? 'an agent').join(', ')
}

/** One line for an Orca-only item; null for what the transcript already holds. */
export function botMoveJournalLine(body: AgentJournalItemBody): string | null {
  switch (body.kind) {
    case 'bot-item-note':
      return body.entries
        .map((entry) => {
          const item = `#${entry.number} ${entry.title}`
          switch (entry.event) {
            case 'made':
              return `Item made: ${item}`
            case 'status':
              return `Item ${item}: ${entry.from} → ${entry.to}${entry.note ? ` (${clip(entry.note)})` : ''}`
            case 'edited':
              return `Item ${item} edited: ${entry.fields.join(', ')}`
            case 'commented':
              return `Item ${item} comment: ${clip(entry.text)}`
            case 'linked':
              return `Item ${item} linked: ${entry.refs.join(', ')}`
          }
          return `Item ${item} changed`
        })
        .join('\n')
    case 'automation-saved':
      return `Automation ${body.change}: ${body.automation.name}`
    case 'tool-added':
      return `Tool added: ${body.tool.name}`
    case 'wait-ended':
      return `Wait ended: ${body.automation.name}`
    case 'automation-run-not-started':
      return `Automation run didn't start: ${body.run.automation.name} (${clip(body.error)})`
    case 'agent-start':
      return `Worker started (${body.worker.name ?? 'an agent'}): ${clip(body.task)}`
    case 'agent-handoff':
      return `Agent launched (${body.agent.name ?? 'an agent'}): ${clip(body.task)}`
    case 'message': {
      const text = clip(
        body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join(' ')
      )
      if (body.from) {
        return `Message from ${senderNames(body.from.senders)}: ${text}`
      }
      if (body.automationRun) {
        return `Automation run: ${body.automationRun.automation.name}`
      }
      if (body.origin === 'connector') {
        const who = body.asker
          ? `${body.asker.name ?? 'someone'} on ${body.asker.source}`
          : 'a connector'
        return `Message from ${who}: ${text}`
      }
      return null
    }
    case 'approval':
    case 'diff':
    case 'question':
    case 'status':
    case 'tool-call':
    case 'turn':
      return null
  }
}

/** The chat's Orca-only lines, oldest first, and the uploads its messages name. */
export function botMoveChatJournal(
  items: readonly AgentJournalRenderItem[],
  uploadRoot: string
): BotMoveChatJournal {
  const entries: BotMoveChatJournal['entries'] = []
  const uploads = new Set<string>()
  for (const item of items) {
    const line = botMoveJournalLine(item.body)
    if (line) {
      entries.push({ at: item.observedAt, text: line.slice(0, 2000) })
    }
    if (item.body.kind === 'message' || item.body.kind === 'tool-call') {
      agentSessionAttachmentReferences(uploadRoot, item.body).forEach((id) => uploads.add(id))
    }
  }
  return { entries, uploads: [...uploads] }
}

/** The note the new chat shows: what Orca knew of the chat on the old computer. */
export function botMoveChatJournalNote(
  journal: BotMoveChatJournal,
  source: string,
  home: string
): string | null {
  if (journal.entries.length === 0 && journal.uploads.length === 0) {
    return null
  }
  const shown = journal.entries.slice(-MAX_NOTE_LINES)
  const left = journal.entries.length - shown.length
  const lines = shown.map(
    (entry) => `- ${new Date(entry.at).toISOString().slice(0, 16).replace('T', ' ')}: ${entry.text}`
  )
  return [
    `Moved from ${source}. Orca's own entries in this chat there, which the history above doesn't show:`,
    ...(left > 0 ? [`- (${left} earlier entries left out)`] : []),
    ...lines,
    ...(journal.uploads.length
      ? [
          `Files attached in this chat are in ${home}/${BOT_MOVE_ATTACHMENTS_FOLDER}/ (one folder per upload); the history still names their old place.`
        ]
      : [])
  ].join('\n')
}
