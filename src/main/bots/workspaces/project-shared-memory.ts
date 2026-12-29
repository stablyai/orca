import fs from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import {
  capProjectSharedMemoryText,
  formatProjectSharedMemoryBlock,
  PROJECT_SHARED_MEMORY_MAX_BYTES,
  PROJECT_SHARED_MEMORY_MAX_LINES
} from '../../../shared/bots/workspaces/project-shared-memory'
import { isProjectOwnedBot } from '../../../shared/bots/workspaces/project-bot'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { botHomeFolder } from './bot-home'
import {
  resolveProjectBotForWorkspace,
  type ProjectBotWorkspaceStore
} from './bot-project-session-context'

const READ_OVERHEAD_BYTES = 1024

/** Trims a trailing incomplete UTF-8 multi-byte sequence from a fixed-size byte buffer. */
function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) {
    return buf
  }
  const limit = Math.min(4, buf.length)
  for (let back = 1; back <= limit; back += 1) {
    const byte = buf[buf.length - back]!
    // Continuation byte 10xxxxxx: keep walking backwards to find the lead byte.
    if ((byte & 0xc0) === 0x80) {
      continue
    }
    const expected =
      (byte & 0x80) === 0
        ? 1
        : (byte & 0xe0) === 0xc0
          ? 2
          : (byte & 0xf0) === 0xe0
            ? 3
            : (byte & 0xf8) === 0xf0
              ? 4
              : 1
    return expected > back ? buf.subarray(0, buf.length - back) : buf
  }
  return buf.subarray(0, Math.max(0, buf.length - limit))
}

async function readBoundedUtf8File(
  filePath: string,
  maxBytes: number
): Promise<{ text: string; sourceTruncated: boolean } | null> {
  const fh = await fs.open(filePath, 'r').catch(() => null)
  if (!fh) {
    return null
  }
  try {
    const stat = await fh.stat().catch(() => null)
    if (!stat || !stat.isFile() || stat.size === 0) {
      return null
    }
    const readSize = Math.min(stat.size, maxBytes + READ_OVERHEAD_BYTES)
    const buffer = Buffer.allocUnsafe(readSize)
    const { bytesRead } = await fh.read(buffer, 0, readSize, 0)
    if (bytesRead === 0) {
      return null
    }
    const slice =
      stat.size > bytesRead
        ? trimIncompleteUtf8Tail(buffer.subarray(0, bytesRead))
        : buffer.subarray(0, bytesRead)
    return {
      text: slice.toString('utf8'),
      sourceTruncated: stat.size > bytesRead
    }
  } catch {
    return null
  } finally {
    await fh.close().catch(() => undefined)
  }
}

export type ProjectSharedMemoryStore = ProjectBotWorkspaceStore

/** Reads and formats a local Project Bot's concise read-only MEMORY.md (never SOUL.md) for dispatched workers. */
export async function readProjectBotSharedMemory(args: {
  bot: Pick<Bot, 'name' | 'folder' | 'projectId' | 'projectOwned' | 'hostId'> &
    Partial<Pick<Bot, 'paused'>>
  projectName?: string | null
  botsRoot?: string
  maxLines?: number
  maxBytes?: number
}): Promise<string | null> {
  const { bot } = args
  if (
    !isProjectOwnedBot(bot) ||
    bot.hostId !== LOCAL_EXECUTION_HOST_ID ||
    !bot.name.trim() ||
    !bot.folder?.trim()
  ) {
    return null
  }
  const maxBytes = args.maxBytes ?? PROJECT_SHARED_MEMORY_MAX_BYTES
  const maxLines = args.maxLines ?? PROJECT_SHARED_MEMORY_MAX_LINES
  const memoryPath = join(botHomeFolder(bot, args.botsRoot), 'MEMORY.md')
  const read = await readBoundedUtf8File(memoryPath, maxBytes)
  const capped = read
    ? capProjectSharedMemoryText(read.text, {
        maxLines,
        maxBytes,
        sourceTruncated: read.sourceTruncated
      })
    : null
  if (!capped) {
    return null
  }
  return formatProjectSharedMemoryBlock({
    projectName: args.projectName,
    botName: bot.name,
    content: capped.text,
    truncated: capped.truncated,
    omittedLines: capped.omittedLines
  })
}

/** Resolves concise read-only shared project MEMORY.md for dispatched workers in a local Git worktree or non-bot folder workspace; null elsewhere. */
export async function resolveWorkspaceProjectSharedMemory(args: {
  workspaceId: string
  executionHostId?: ExecutionHostId
  store: ProjectSharedMemoryStore | undefined
  botsRoot?: string
}): Promise<string | null> {
  const projectBot = resolveProjectBotForWorkspace({
    workspaceId: args.workspaceId,
    executionHostId: args.executionHostId,
    store: args.store
  })
  if (!projectBot) {
    return null
  }
  const projectName =
    args.store?.getProjects?.().find((entry) => entry.id === projectBot.projectId)?.displayName ??
    null
  return readProjectBotSharedMemory({
    bot: projectBot,
    projectName,
    botsRoot: args.botsRoot
  })
}
