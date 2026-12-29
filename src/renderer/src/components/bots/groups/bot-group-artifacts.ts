import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  botGroupCompletedReply,
  botGroupRemoteKey,
  botGroupTurnReplyText,
  readBotGroupDisplayTurn,
  type BotGroupMessage,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import { filePreviewExtension, filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import { parseFileLinkLocation } from '#shared/file-links/file-link-location'
import {
  createNativeChatFileHref,
  routeNativeChatHref
} from '#shared/native-chat/file-access/native-chat-href-routing'
import {
  isGeneratedImageOperation,
  isImageOperation
} from '#shared/native-chat/transcript/images/native-chat-generated-image'
import { nativeChatMarkdownSharedFileSources } from '@/components/native-chat/markdown/native-chat-markdown-image-sources'
import { basename } from '@/lib/path'
import type { BotGroupSession } from './BotGroupSessionReader'

export type GroupArtifact = {
  roomId: string
  botId: string
  botName: string
  messageId: string
  time: number
  path: string
  kind: 'image' | 'video' | 'audio' | 'document' | 'other'
  href: string
  canPreview: boolean
}

type Source = Omit<GroupArtifact, 'path' | 'kind' | 'href' | 'canPreview'>
type FileLink = { path: string; href: string }
const documents = new Set([
  '.md',
  '.mdx',
  '.markdown',
  '.txt',
  '.html',
  '.htm',
  '.rtf',
  '.csv',
  '.tsv',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.xls',
  '.xlsx',
  '.odt'
])

function kindOf(path: string): GroupArtifact['kind'] {
  const kind = filePreviewForPath(path)?.kind
  return kind === 'pdf' || documents.has(filePreviewExtension(path))
    ? 'document'
    : (kind ?? 'other')
}

function replyFiles(text: string | null): FileLink[] {
  if (!text) {
    return []
  }
  const urls = nativeChatMarkdownSharedFileSources({ blocks: [{ type: 'text', text }] })
  return urls.flatMap((href) => {
    const route = routeNativeChatHref(href)
    if (route.kind !== 'file') {
      return []
    }
    const path =
      route.pathKind === 'literal'
        ? route.pathText
        : parseFileLinkLocation(route.pathText)?.pathText
    // Bare Markdown destinations can be navigation labels. A path can name an extensionless file.
    return path && (filePreviewExtension(path) || /[\\/]/.test(path)) ? [{ path, href }] : []
  })
}

// A growing answer must not parse settled replies on every streamed token.
const cache = new WeakMap<readonly AgentJournalRenderItem[], WeakMap<BotGroupTurn, FileLink[]>>()

function turnFiles(turn: BotGroupTurn, rows: readonly AgentJournalRenderItem[]): FileLink[] {
  const turns = cache.get(rows) ?? new WeakMap<BotGroupTurn, FileLink[]>()
  const previous = turns.get(turn)
  if (previous) {
    return previous
  }
  const full = botGroupCompletedReply(rows)?.full
  const files = replyFiles(botGroupTurnReplyText(full ?? turn.reply, turn.answer))
  for (const row of rows) {
    const { body } = row
    if (!isRootAgentJournalItem(row) || body.kind !== 'message' || body.role !== 'assistant') {
      continue
    }
    if (body.blocks.some(isImageOperation) && !body.blocks.some(isGeneratedImageOperation)) {
      continue
    }
    for (const block of body.blocks) {
      if (block.type === 'image-ref' && block.path) {
        files.push({ path: block.path, href: createNativeChatFileHref(block.path, 'literal') })
      }
    }
  }
  turns.set(turn, files)
  cache.set(rows, turns)
  return files
}

function collect(source: Source, links: FileLink[], canPreview: boolean): GroupArtifact[] {
  const result: GroupArtifact[] = []
  for (const { path, href } of links) {
    if (basename(path) && !/^[\\/]{2}|(?:^|[\\/])\.{0,2}$/.test(path)) {
      result.push({ ...source, path, kind: kindOf(path), href, canPreview })
    }
  }
  return result
}

export function groupTurnArtifacts(
  roomId: string,
  createdAt: number,
  turn: BotGroupTurn,
  rows: readonly AgentJournalRenderItem[]
): GroupArtifact[] {
  return collect(
    {
      roomId,
      botId: turn.botId,
      botName: turn.botName,
      time: turn.endedAt ?? createdAt,
      messageId: turn.operationId
    },
    turnFiles(turn, rows),
    !turn.revoked
  )
}

/** Only the files bots shared in this room. Never infer output from a tool's input or list a bot's folder. */
export function groupRoomArtifacts(
  groupId: string,
  roomId: string,
  messages: readonly BotGroupMessage[],
  sessions?: ReadonlyMap<string, Pick<BotGroupSession, 'groupTurnItems'>>
): GroupArtifact[] {
  const result: GroupArtifact[] = []
  for (const message of messages) {
    if (message.groupId !== groupId || (message.threadId ?? groupId) !== roomId) {
      continue
    }
    for (const saved of message.turns) {
      const { turn, journalItems, openerKeepsTurn } = readBotGroupDisplayTurn(
        saved,
        sessions?.get(saved.sessionId)?.groupTurnItems
      )
      if (openerKeepsTurn || turn.error !== undefined) {
        continue
      }
      result.push(...groupTurnArtifacts(roomId, message.createdAt, turn, journalItems))
    }
    for (const ask of message.remoteAsks ?? []) {
      if (ask.reply?.kind === 'answer') {
        // A mailed answer carries text only. Its paths belong to a different computer.
        result.push(
          ...collect(
            {
              roomId,
              botId: botGroupRemoteKey(ask),
              botName: ask.name,
              messageId: message.id,
              time: message.createdAt
            },
            replyFiles(ask.reply.text),
            false
          )
        )
      }
    }
  }
  return result
}
