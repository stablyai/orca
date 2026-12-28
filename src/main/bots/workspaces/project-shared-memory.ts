import fs from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import {
  capProjectSharedMemoryText,
  formatProjectBotHandoffBridge,
  formatProjectSharedMemoryBlock,
  PROJECT_SHARED_MEMORY_MAX_BYTES,
  PROJECT_SHARED_MEMORY_MAX_LINES
} from '../../../shared/bots/workspaces/project-shared-memory'
import {
  findProjectBot,
  findProjectBotForFolderWorkspace,
  findProjectIdForRepo,
  isProjectOwnedBot
} from '../../../shared/bots/workspaces/project-bot'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { botHomeFolder } from './bot-home'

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

export type ProjectSharedMemoryStore = {
  getBots?: () => readonly Bot[]
  getRepo?: (repoId: string) => Repo | undefined
  getRepos?: () => readonly Repo[]
  getProjects?: () => readonly Project[]
  getProjectHostSetups?: () => readonly ProjectHostSetup[]
  getFolderWorkspace?: (
    id: string
  ) =>
    | Pick<FolderWorkspace, 'id' | 'projectId' | 'botOwner' | 'connectionId' | 'executionHostId'>
    | undefined
}

/** Reads and formats a local Project Bot's MEMORY.md (read-only, never SOUL.md) plus its reverse handoff coordination bridge. */
export async function readProjectBotSharedMemory(args: {
  bot: Pick<Bot, 'name' | 'folder' | 'projectId' | 'projectOwned' | 'hostId'> &
    Partial<Pick<Bot, 'paused'>>
  projectName?: string | null
  botsRoot?: string
  maxLines?: number
  maxBytes?: number
}): Promise<string | null> {
  const { bot } = args
  if (!isProjectOwnedBot(bot) || bot.hostId !== LOCAL_EXECUTION_HOST_ID || !bot.name.trim()) {
    return null
  }
  const bridge = bot.paused ? null : formatProjectBotHandoffBridge({ botName: bot.name })
  let memoryBlock: string | null = null
  if (bot.folder?.trim()) {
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
    if (capped) {
      memoryBlock = formatProjectSharedMemoryBlock({
        projectName: args.projectName,
        botName: bot.name,
        content: capped.text,
        truncated: capped.truncated,
        omittedLines: capped.omittedLines
      })
    }
  }
  if (memoryBlock && bridge) {
    return `${memoryBlock}\n\n${bridge}`
  }
  return memoryBlock ?? bridge
}

/** Resolves read-only shared project MEMORY.md for a local Git worktree or non-bot folder workspace; null elsewhere. */
export async function resolveWorkspaceProjectSharedMemory(args: {
  workspaceId: string
  executionHostId?: ExecutionHostId
  store: ProjectSharedMemoryStore | undefined
  botsRoot?: string
}): Promise<string | null> {
  const { workspaceId, executionHostId, store } = args
  if (
    !store ||
    !workspaceId ||
    isFloatingWorkspaceId(workspaceId) ||
    (executionHostId && executionHostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    return null
  }
  const bots = store.getBots?.() ?? []
  if (bots.length === 0) {
    return null
  }
  const projects = store.getProjects?.() ?? []
  const projectHostSetups = store.getProjectHostSetups?.() ?? []
  let projectBot: Bot | null = null

  const parsed = parseWorkspaceKey(workspaceId)
  if (parsed?.type === 'folder') {
    // Bot homes already load their own writable MEMORY.md in the bot preamble.
    if (bots.some((entry) => entry.folderWorkspaceId === parsed.folderWorkspaceId)) {
      return null
    }
    const folderWorkspace = store.getFolderWorkspace?.(parsed.folderWorkspaceId)
    if (
      !folderWorkspace ||
      folderWorkspace.connectionId ||
      (folderWorkspace.executionHostId &&
        folderWorkspace.executionHostId !== LOCAL_EXECUTION_HOST_ID)
    ) {
      return null
    }
    projectBot = findProjectBotForFolderWorkspace({ folderWorkspace, bots })
  } else {
    const worktree = splitWorktreeId(workspaceId)
    if (!worktree?.repoId) {
      return null
    }
    const repo =
      store.getRepo?.(worktree.repoId) ??
      store.getRepos?.().find((entry) => entry.id === worktree.repoId)
    if (!repo || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      return null
    }
    const projectId = findProjectIdForRepo(repo, projects, projectHostSetups)
    if (!projectId) {
      return null
    }
    projectBot = findProjectBot(bots, projectId, LOCAL_EXECUTION_HOST_ID)
  }

  if (!projectBot || projectBot.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const projectName =
    projects.find((entry) => entry.id === projectBot.projectId)?.displayName ?? null
  return readProjectBotSharedMemory({
    bot: projectBot,
    projectName,
    botsRoot: args.botsRoot
  })
}
