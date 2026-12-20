import { basename, extname, isAbsolute, join, relative } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../shared/agent-session/agent-session-attachments'
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import {
  isChatAttachmentStorePath,
  nativeChatAttachmentSpans
} from '../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../shared/native-chat/input/composer/agent-image-paste'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  endedChatTurnOpener,
  endedChatTurnRow
} from '../external-conversations/external-conversation-turn-opener'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../native-chat/agent-session-wire/host/structured-agent-session-provider-child'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeRootOf } from './bot-home-chat-name'
import { botOfSession } from './bot-session-tabs'
import { isUntaggedUserMessage, realTurnCompleted } from './bot-turn-rows'
import { confineBotShareFolderRead } from './team-share/bot-share-folder'

export async function attachBotHomeTurnZip(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  host: Pick<StructuredAgentSessionHost, 'conversation' | 'deps'>,
  sessionId: string,
  turnId: string
): Promise<void> {
  const store = getAgentSessionAttachmentStore()
  const bot = botOfSession(runtime.bots, sessionId, host)
  if (!store || !bot || botHomeOfSession(bot, sessionId, botHomeRootOf(host)) === null) {
    return
  }
  const { journal } = await host.conversation(sessionId)
  const { epoch } = journal.cursor()
  const rows = await readTurnEndedItems(journal.reads, turnId, null)
  const turn = endedChatTurnRow(rows.items, turnId)
  const opener = endedChatTurnOpener(rows, turnId)?.body
  if (
    !turn ||
    opener?.kind !== 'message' ||
    !isUntaggedUserMessage(opener) ||
    opener.connectorDelivery ||
    opener.connectorClaim ||
    !realTurnCompleted(rows, turnId)
  ) {
    return
  }
  const reply = rows.items.findLast(
    (item) =>
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turn.itemId &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'message' &&
      item.body.role === 'assistant'
  )
  if (!reply?.turnScope || reply.body.kind !== 'message') {
    return
  }
  const identity = parseAgentJournalItemKey(reply.itemId)
  if (!identity) {
    return
  }
  for (const [index, block] of reply.body.blocks.entries()) {
    if (block.type !== 'text') {
      continue
    }
    const zip = nativeChatAttachmentSpans(
      block.text,
      (path) =>
        isAbsolute(path) &&
        extname(path).toLowerCase() === '.zip' &&
        !isChatAttachmentStorePath(path)
    ).find(
      ({ start, end }) =>
        !block.text.slice(block.text.lastIndexOf('\n', start - 1) + 1, start).trim() &&
        !block.text.slice(end).split('\n', 1)[0]?.trim()
    )
    if (!zip) {
      continue
    }
    const worktree = folderWorkspaceKey(bot.folderWorkspaceId)
    const target = await runtime.resolveRuntimeFileTarget(worktree)
    if (target.executionHostId !== 'local') {
      return
    }
    const root = target.worktree.path
    const params = { worktree, relativePath: relative(root, zip.path) }
    const scope = { botId: bot.id }
    const confined = await confineBotShareFolderRead(runtime, scope, params)
    if (!confined?.relativePath) {
      return
    }
    const source = join(confined.realRoot, confined.relativePath)
    const { handle, stats } = await openLocalRegularFile(source)
    let bytes: Buffer
    try {
      if (stats.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
        return
      }
      bytes = await readLocalFileBounded(handle, AGENT_SESSION_ATTACHMENT_MAX_BYTES, stats.size)
      const [current, canonical, info] = await Promise.all([
        confineBotShareFolderRead(runtime, scope, params),
        realpath(source),
        stat(source)
      ])
      if (
        current?.realRoot !== confined.realRoot ||
        current.relativePath !== confined.relativePath ||
        canonical !== source ||
        info.dev !== stats.dev ||
        info.ino !== stats.ino ||
        info.size !== bytes.length ||
        info.mtimeMs !== stats.mtimeMs ||
        info.ctimeMs !== stats.ctimeMs
      ) {
        return
      }
    } finally {
      await handle.close()
    }
    const stored = await store.storeFile(basename(zip.path), bytes)
    const reference = formatNativeChatFileReference(stored)
    const blocks = reply.body.blocks.slice()
    blocks[index] = {
      ...block,
      text: block.text.slice(0, zip.start) + reference + block.text.slice(zip.end)
    }
    await journal.appendClaimingAttachments(
      identity,
      { ...reply.body, blocks },
      {
        fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
        turnScope: reply.turnScope
      },
      {
        epoch,
        revision: reply.revision,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: reference }] }
      }
    )
    return
  }
}
