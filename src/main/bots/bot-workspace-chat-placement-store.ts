import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { Bot } from '../../shared/bot-types'
import { botHomeFolder, type BotHomeFilesystem } from './bot-home'
import {
  editWorkspaceChatPlacement,
  type WorkspaceChatPlacements
} from './bot-workspace-chat-placement'

// Older builds rewrite bot.json without newer fields, but never touch this sidecar.
const PLACEMENTS_FILE = 'workspace-chat-placements.json'
const MAX_PLACEMENTS_BYTES = 1024 * 1024

const PlacementFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    placements: z.array(z.object({ instanceId: z.string().min(1), chatId: z.string().min(1) }))
  })
)

type PlacementStoreDeps = {
  filesystem: BotHomeFilesystem
  botsRoot: () => string
}

function placementsPath(bot: Bot, deps: PlacementStoreDeps): string {
  return join(botHomeFolder(bot, deps.botsRoot()), PLACEMENTS_FILE)
}

export async function readWorkspaceChatPlacements(
  bot: Bot,
  deps: PlacementStoreDeps
): Promise<WorkspaceChatPlacements> {
  const path = placementsPath(bot, deps)
  const stamp = await deps.filesystem.statFile(path)
  if (!stamp) {
    if (await deps.filesystem.fileMissing(path)) {
      // Read records written by the original Bot-field implementation once; the next edit migrates them.
      return bot.workspaceChatPlacements ?? []
    }
    throw new Error('workspace_chat_placements_unreadable')
  }
  if (stamp.size > MAX_PLACEMENTS_BYTES) {
    throw new Error('workspace_chat_placements_too_large')
  }
  const bytes = await deps.filesystem.readBytes(path)
  if (!bytes || bytes.byteLength > MAX_PLACEMENTS_BYTES) {
    throw new Error('workspace_chat_placements_unreadable')
  }
  try {
    return PlacementFileSchema.parse(JSON.parse(bytes.toString('utf8'))).placements
  } catch (error) {
    throw new Error('workspace_chat_placements_invalid', { cause: error })
  }
}

export async function writeWorkspaceChatPlacement(
  bot: Bot,
  deps: PlacementStoreDeps,
  instanceId: string,
  chatId: string | null
): Promise<{
  placements: WorkspaceChatPlacements
  previousChatId: string | null
  changed: boolean
}> {
  const placements = await readWorkspaceChatPlacements(bot, deps)
  const previousChatId = placements.find((entry) => entry.instanceId === instanceId)?.chatId ?? null
  const edit = editWorkspaceChatPlacement(
    { ...bot, workspaceChatPlacements: placements },
    instanceId,
    chatId
  )
  if (!edit) {
    return { placements, previousChatId, changed: false }
  }
  const next = edit.workspaceChatPlacements ?? []
  const bytes = Buffer.from(`${JSON.stringify({ version: 1, placements: next }, null, 2)}\n`)
  if (bytes.byteLength > MAX_PLACEMENTS_BYTES) {
    throw new Error('workspace_chat_placements_too_large')
  }
  await deps.filesystem.replaceBytes(placementsPath(bot, deps), bytes)
  return { placements: next, previousChatId, changed: true }
}
