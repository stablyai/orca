// A moved chat's Orca-only journal entries and uploads, on each side: read from the old chat's
// journal into the package, and laid in the new chat as one Orca note.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  agentSessionAttachmentStoreRoot
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import { botMovePackageRoleOf, type BotMovePackageEntry } from './bot-move-package'
import {
  BOT_MOVE_ATTACHMENTS_FOLDER,
  BotMoveChatJournalSchema,
  botMoveChatJournal,
  botMoveChatJournalNote
} from './bot-move-chat-journal'

const PAGE = 200
// A chat longer than this carries its newest entries only.
const MAX_ITEMS = 50_000

export function botMoveChatJournalPath(sessionId: string): string {
  return `chat/${sessionId}/journal.json`
}

/** Every item of the chat, oldest first; empty when its journal can't be read (its history then
 *  comes from the transcript alone). */
async function readChatItems(sessionId: string): Promise<AgentJournalRenderItem[]> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  const items: AgentJournalRenderItem[] = []
  let before: AgentJournalCursor | undefined
  try {
    while (items.length < MAX_ITEMS) {
      const result = await host.history(
        before
          ? { sessionId, direction: 'before', cursor: before, limit: PAGE }
          : { sessionId, direction: 'tail', limit: PAGE },
        'own-agent'
      )
      // A reset answers a cursor read with a tail page: what was read so far stands.
      if (before && !result.ok) {
        break
      }
      const page = result.page
      items.unshift(...page.items)
      if (!page.hasOlder || page.items.length === 0 || !page.window.nextCursor) {
        break
      }
      before = page.window.nextCursor
    }
  } catch (error) {
    console.warn('[bots] a moved chat’s Orca entries couldn’t be read:', error)
  }
  return items
}

/** The package entries for the chats' Orca-only entries and the uploads their messages name. */
export async function botMoveChatJournalEntries(
  sessionIds: readonly string[]
): Promise<BotMovePackageEntry[]> {
  const uploadRoot = agentSessionAttachmentStoreRoot(getProfileUserDataPath())
  const entries: BotMovePackageEntry[] = []
  const uploads = new Set<string>()
  for (const sessionId of sessionIds) {
    const journal = botMoveChatJournal(await readChatItems(sessionId), uploadRoot)
    journal.uploads.forEach((id) => uploads.add(id))
    entries.push({
      path: botMoveChatJournalPath(sessionId),
      bytes: Buffer.from(JSON.stringify(journal), 'utf8')
    })
  }
  for (const id of uploads) {
    const folder = join(uploadRoot, id)
    // An upload the store has swept since is simply not carried.
    for (const name of await readdir(folder).catch(() => [])) {
      const path = `home/${BOT_MOVE_ATTACHMENTS_FOLDER}/${id}/${name}`
      const info = await lstat(join(folder, name)).catch(() => null)
      if (
        name !== AGENT_SESSION_ATTACHMENT_PART_FILE &&
        info?.isFile() &&
        botMovePackageRoleOf(path) === 'home'
      ) {
        entries.push({ path, sourcePath: join(folder, name) })
      }
    }
  }
  return entries
}

/** Lays the carried entries in the adopted chat as one Orca note; a package from the first builds
 *  has none. */
export async function noteBotMoveChatJournal(
  runtime: OrcaRuntimeService,
  input: {
    staging: string
    oldSessionId: string
    sessionId: string
    source: string
    home: string
    moveId: string
  }
): Promise<void> {
  const text = await readFile(
    join(input.staging, ...botMoveChatJournalPath(input.oldSessionId).split('/')),
    'utf8'
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (text === null) {
    return
  }
  const note = botMoveChatJournalNote(
    BotMoveChatJournalSchema.parse(JSON.parse(text)),
    input.source,
    input.home
  )
  if (note) {
    await writeStructuredAgentSessionOrcaNote(
      await requireStructuredHost(runtime),
      input.sessionId,
      `bot-move:${input.moveId}`,
      { kind: 'status', text: note }
    )
  }
}
