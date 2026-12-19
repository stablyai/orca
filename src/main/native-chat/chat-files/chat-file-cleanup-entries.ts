// Orca-data storage entries for per-chat file cleanup: chat-scratch, agy-sessions, acp-instructions,
// hand-off snapshots, and rewind checkpoints.

import type { Dirent } from 'node:fs'
import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { agentSessionAttachmentStoreRoot } from '../agent-session-attachments/agent-session-attachment-references'
import {
  mcpAppCallOwner,
  mcpAppOutcomeRoot,
  updateMcpAppCalls
} from '../mcp-apps/mcp-app-call-directories'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { antigravitySessionSlotsRoot } from '../../antigravity/antigravity-session-store'
import {
  deleteAntigravitySessionSlot,
  deleteAntigravitySessionSlotDir,
  stripAntigravitySessionSlot
} from '../../antigravity/antigravity-session-slot-cleanup'
import { removeAgentSessionContextSnapshot } from '../conversation-context/agent-session-context-snapshots'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderFor,
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../conversation-files/native-chat-scratch-folder'
import type { ChatFileCleanupCandidate, ChatFileCleanupEntry } from './chat-file-cleanup'

// Legacy visuals cleanup renamed folders before removal; interrupted removals leave these behind.
const EXPIRED_SUFFIX = '.expired'
const AGY_UNOWNED_GRACE_MS = 15 * 60_000
const YIELD_EVERY = 32

const defaultRemove = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: 3 })

async function listDirents(root: string): Promise<Dirent[]> {
  try {
    if (!(await lstat(root)).isDirectory()) {
      return []
    }
    return await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

async function mapDirentsYielding(
  root: string,
  map: (entry: Dirent) => ChatFileCleanupCandidate | null
): Promise<ChatFileCleanupCandidate[]> {
  const dirents = await listDirents(root)
  const out: ChatFileCleanupCandidate[] = []
  for (let i = 0; i < dirents.length; i += 1) {
    if (i > 0 && i % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    const candidate = map(dirents[i])
    if (candidate) {
      out.push(candidate)
    }
  }
  return out
}

// A downgraded host can forget a chat with pending receipts. Only remove empty slots.
async function removeEmptyOutcome(path: string) {
  try {
    await rmdir(path)
    return true
  } catch (error) {
    if (
      isDefinitiveAbsence(error) ||
      (error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOTEMPTY' || error.code === 'EEXIST'))
    ) {
      return false
    }
    throw error
  }
}

export function createOrcaDataChatFileEntries(deps: {
  stateDirectory: string
  deleteSessionCheckpoints: (sessionId: string) => Promise<unknown>
  remove?: (path: string) => Promise<void>
}): ChatFileCleanupEntry[] {
  const remove = deps.remove ?? defaultRemove
  const { stateDirectory } = deps
  const scratchRoot = nativeChatScratchRootFor(stateDirectory)
  const outcomesRoot = mcpAppOutcomeRoot(agentSessionAttachmentStoreRoot(stateDirectory))
  const outcomes = () =>
    mapDirentsYielding(outcomesRoot, (entry) => {
      const folderName = entry.isDirectory() && mcpAppCallOwner(entry.name)
      if (!folderName) {
        return null
      }
      const path = join(outcomesRoot, entry.name)
      return {
        path,
        folderName,
        remove: () => updateMcpAppCalls(folderName, () => removeEmptyOutcome(path))
      }
    })
  const agyRoot = antigravitySessionSlotsRoot(stateDirectory)
  const instructionsRoot = join(stateDirectory, 'acp-instructions')

  return [
    {
      name: 'mcp-app-outcomes',
      removeForChat: (record) =>
        updateMcpAppCalls(nativeChatScratchFolderName(record.sessionId), async () => {
          const owner = nativeChatScratchFolderName(record.sessionId)
          for (const candidate of await outcomes()) {
            if (candidate.folderName === owner) {
              await removeEmptyOutcome(candidate.path)
            }
          }
        }),
      listCandidates: outcomes
    },
    {
      name: 'chat-scratch',
      removeForChat: async (record) => {
        const folder = nativeChatScratchFolderFor(stateDirectory, record.sessionId)
        await Promise.all([remove(folder), remove(`${folder}${EXPIRED_SUFFIX}`)])
      },
      listCandidates: () =>
        mapDirentsYielding(scratchRoot, (entry) => {
          const folderName = entry.name.endsWith(EXPIRED_SUFFIX)
            ? entry.name.slice(0, -EXPIRED_SUFFIX.length)
            : entry.name
          // Dirents inspect the entry itself; never follow or remove symlinks.
          return entry.isDirectory() && isNativeChatScratchFolderName(folderName)
            ? { path: join(scratchRoot, entry.name), folderName }
            : null
        })
    },
    {
      name: 'agy-sessions',
      appliesToStrip: (record) => record.provider === 'antigravity',
      stripAtRest: (record) =>
        record.provider === 'antigravity'
          ? stripAntigravitySessionSlot(stateDirectory, record.sessionId)
          : Promise.resolve(false),
      removeForChat: (record) =>
        record.provider === 'antigravity'
          ? deleteAntigravitySessionSlot(stateDirectory, record.sessionId)
          : Promise.resolve(),
      listCandidates: () =>
        mapDirentsYielding(agyRoot, (entry) => {
          if (!entry.isDirectory() || !isNativeChatScratchFolderName(entry.name)) {
            return null
          }
          const path = join(agyRoot, entry.name)
          return {
            path,
            folderName: entry.name,
            minAgeMs: AGY_UNOWNED_GRACE_MS,
            remove: () => deleteAntigravitySessionSlotDir(path)
          }
        })
    },
    {
      name: 'acp-instructions',
      removeForChat: async (record) => {
        const hash = nativeChatScratchFolderName(record.sessionId)
        await Promise.all([
          remove(join(instructionsRoot, `${hash}.md`)),
          remove(join(instructionsRoot, hash))
        ])
      },
      listCandidates: () =>
        mapDirentsYielding(instructionsRoot, (entry) => {
          if (entry.isDirectory() && isNativeChatScratchFolderName(entry.name)) {
            return { path: join(instructionsRoot, entry.name), folderName: entry.name }
          }
          if (
            entry.isFile() &&
            entry.name.endsWith('.md') &&
            isNativeChatScratchFolderName(entry.name.slice(0, -3))
          ) {
            return { path: join(instructionsRoot, entry.name), folderName: entry.name.slice(0, -3) }
          }
          return null
        })
    },
    {
      name: 'handoff-snapshot',
      removeForChat: (record) => removeAgentSessionContextSnapshot(stateDirectory, record.sessionId)
    },
    {
      name: 'checkpoints',
      removeForChat: async (record) => {
        await deps.deleteSessionCheckpoints(record.sessionId)
      }
    }
  ]
}
