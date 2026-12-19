// Orca-data storage entries for per-chat file cleanup: chat-scratch, agy-sessions, acp-instructions,
// hand-off snapshots, and rewind checkpoints.

import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { openDirectory } from '../../../shared/open-directory'
import type { Dirent } from 'node:fs'
import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { antigravitySessionSlotsRoot } from '../../antigravity/antigravity-session-store'
import {
  cleanProfileSlot,
  profileSlotRoots,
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

  let inventory: Map<string, string[]> | undefined
  const cleanProfiles = async (sessionId: string, forget: boolean) => {
    const name = nativeChatScratchFolderName(sessionId)
    let stripped = false
    const errors: unknown[] = []
    const failed = (error: unknown) => void errors.push(error)
    const roots = inventory ? (inventory.get(name) ?? []) : profileSlotRoots(stateDirectory, errors)
    for await (const root of roots) {
      const changed = await cleanProfileSlot(join(root, name), forget).catch(failed)
      stripped ||= !!changed
    }
    if (errors.length) {
      throw new AggregateError(errors, 'Antigravity profile cleanup failed')
    }
    return stripped
  }
  return [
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
      name: 'profile-agy-sessions',
      appliesToStrip: ({ provider, sessionId }) =>
        provider === 'antigravity' &&
        (!inventory || inventory.has(nativeChatScratchFolderName(sessionId))),
      stripAtRest: (record) => cleanProfiles(record.sessionId, false),
      removeForChat: async (record) => {
        if (record.provider === 'antigravity') {
          await cleanProfiles(record.sessionId, true)
        }
      },
      listCandidates: async (stop) => {
        const result: ChatFileCleanupCandidate[] = []
        const found = new Map<string, string[]>()
        const errors: unknown[] = []
        for await (const root of profileSlotRoots(stateDirectory, errors, stop)) {
          try {
            for await (const entry of await openDirectory(root)) {
              if (stop?.()) {
                return result
              }
              const folderName = entry.name
              if (entry.isDirectory() && isNativeChatScratchFolderName(folderName)) {
                const roots = found.get(folderName) ?? []
                roots.push(root)
                found.set(folderName, roots)
                const path = join(root, folderName)
                const remove = () => cleanProfileSlot(path, true)
                result.push({ path, folderName, minAgeMs: AGY_UNOWNED_GRACE_MS, remove })
              }
            }
          } catch (error) {
            errors.push(error)
          }
        }
        const incomplete = errors.some((e) => !isENOENT(e))
        inventory = incomplete || stop?.() ? undefined : found
        if (incomplete) {
          console.warn('Antigravity profile listing failed', errors)
        }
        return result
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
