// Orca-data storage entries for per-chat file cleanup: chat-scratch, agy-sessions, acp-instructions,
// hand-off snapshots, and rewind checkpoints.

import type { Dirent } from 'node:fs'
import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  antigravitySessionSlotsRoot,
  deleteAntigravitySessionSlot,
  deleteAntigravitySessionSlotDir,
  stripAntigravitySessionSlot
} from '../../antigravity/antigravity-session-store'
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

export function createOrcaDataChatFileEntries(deps: {
  stateDirectory: string
  deleteSessionCheckpoints: (sessionId: string) => Promise<unknown>
  remove?: (path: string) => Promise<void>
}): ChatFileCleanupEntry[] {
  const remove = deps.remove ?? defaultRemove
  const { stateDirectory } = deps
  const scratchRoot = nativeChatScratchRootFor(stateDirectory)
  const agyRoot = antigravitySessionSlotsRoot(stateDirectory)
  const instructionsRoot = join(stateDirectory, 'acp-instructions')

  return [
    {
      name: 'chat-scratch',
      removeForChat: async (record) => {
        const folder = nativeChatScratchFolderFor(stateDirectory, record.sessionId)
        await Promise.all([remove(folder), remove(`${folder}${EXPIRED_SUFFIX}`)])
      },
      listCandidates: async () => {
        const out: ChatFileCleanupCandidate[] = []
        for (const entry of await listDirents(scratchRoot)) {
          const folderName = entry.name.endsWith(EXPIRED_SUFFIX)
            ? entry.name.slice(0, -EXPIRED_SUFFIX.length)
            : entry.name
          // Dirents inspect the entry itself; never follow or remove symlinks.
          if (entry.isDirectory() && isNativeChatScratchFolderName(folderName)) {
            out.push({ path: join(scratchRoot, entry.name), folderName })
          }
        }
        return out
      }
    },
    {
      name: 'agy-sessions',
      appliesToStrip: (record) => record.provider === 'antigravity',
      stripAtRest: (record) =>
        record.provider === 'antigravity'
          ? stripAntigravitySessionSlot(stateDirectory, record.sessionId)
          : Promise.resolve(),
      removeForChat: (record) =>
        record.provider === 'antigravity'
          ? deleteAntigravitySessionSlot(stateDirectory, record.sessionId)
          : Promise.resolve(),
      listCandidates: async () => {
        const out: ChatFileCleanupCandidate[] = []
        for (const entry of await listDirents(agyRoot)) {
          if (entry.isDirectory() && isNativeChatScratchFolderName(entry.name)) {
            const path = join(agyRoot, entry.name)
            out.push({
              path,
              folderName: entry.name,
              minAgeMs: AGY_UNOWNED_GRACE_MS,
              remove: () => deleteAntigravitySessionSlotDir(path)
            })
          }
        }
        return out
      }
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
      listCandidates: async () => {
        const out: ChatFileCleanupCandidate[] = []
        for (const entry of await listDirents(instructionsRoot)) {
          if (entry.isDirectory() && isNativeChatScratchFolderName(entry.name)) {
            out.push({ path: join(instructionsRoot, entry.name), folderName: entry.name })
          } else if (
            entry.isFile() &&
            entry.name.endsWith('.md') &&
            isNativeChatScratchFolderName(entry.name.slice(0, -3))
          ) {
            out.push({
              path: join(instructionsRoot, entry.name),
              folderName: entry.name.slice(0, -3)
            })
          }
        }
        return out
      }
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
