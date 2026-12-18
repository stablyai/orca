import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import {
  mcpAppCallDirectoryName,
  mcpAppOutcomeRoot,
  updateMcpAppCalls
} from './mcp-app-call-directories'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'

const pendingCall = lazyZodSchema(() =>
  z.object({
    receipt: z.string().uuid(),
    tool: z.string().min(1).max(512),
    attemptId: z.string().uuid().optional()
  })
)
export type PendingCall = z.infer<typeof pendingCall> & { legacy?: boolean }
export type McpAppCallKey = { sessionId: string; view: string }

const unavailable = () => new Error('Cannot verify stored tool calls. Check the host storage.')
const MAX_PENDING = 4096

async function files(directory: string): Promise<string[]> {
  try {
    return await readdir(directory)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw unavailable()
  }
}

export function mcpAppCallRecord({ sessionId, view }: McpAppCallKey) {
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    throw unavailable()
  }
  // Non-upload directories are outside the attachment sweep. No call arguments or results on disk.
  const storeRoot = store.rootDir
  const root = mcpAppOutcomeRoot(storeRoot)
  const hash = createHash('sha256').update(view).digest('hex')
  const legacyDirectory = join(root, hash)
  const id = mcpAppCallDirectoryName(sessionId, hash)
  const directory = join(root, id)

  async function readAt(folder: string): Promise<PendingCall | null> {
    const entries = await files(folder)
    const name = entries[0]
    if (!name) {
      return null
    }
    if (entries.length !== 1 || !pendingCall.shape.receipt.safeParse(name).success) {
      throw unavailable()
    }
    try {
      const saved = pendingCall.parse(JSON.parse(await readFile(join(folder, name), 'utf8')))
      if (saved.receipt === name) {
        return { ...saved, legacy: folder === legacyDirectory }
      }
    } catch {
      throw unavailable()
    }
    throw unavailable()
  }

  async function persist(call: PendingCall) {
    // A crash after unlink may leave an empty directory. Windows cannot rename over it.
    const entries = (await files(root)).filter((name) => !name.startsWith('.'))
    if (entries.includes(id)) {
      await rmdir(directory).catch(() => {
        throw unavailable()
      })
      entries.splice(entries.indexOf(id), 1)
    }
    if (entries.length >= MAX_PENDING) {
      let count = entries.length
      for (const name of entries) {
        if ((await files(join(root, name))).length === 0) {
          await rmdir(join(root, name)).catch(() => {})
          count--
          if (count < MAX_PENDING) {
            break
          }
        }
      }
      if (count >= MAX_PENDING) {
        throw new Error('Too many unconfirmed tool calls. Check their results first.')
      }
    }
    // Publish a complete receipt before dispatch. Rename cannot replace a non-empty directory.
    const stage = join(root, `.${call.receipt}`)
    const file = join(stage, call.receipt)
    try {
      await mkdir(root, { recursive: true, mode: 0o700 })
      await bestEffortFsyncDirectory(storeRoot)
      await mkdir(stage, { mode: 0o700 })
      try {
        await writeFile(file, JSON.stringify(call), { mode: 0o600, flush: true, flag: 'wx' })
        await rename(stage, directory)
        try {
          await bestEffortFsyncDirectory(directory)
          await bestEffortFsyncDirectory(root)
        } catch (error) {
          await unlink(join(directory, call.receipt)).catch(() => {})
          await rmdir(directory).catch(() => {})
          throw error
        }
      } catch (error) {
        await unlink(file).catch(() => {})
        await rmdir(stage).catch(() => {})
        throw error
      }
    } catch {
      throw unavailable()
    }
  }

  return {
    async read() {
      return (await readAt(directory)) ?? readAt(legacyDirectory)
    },
    hold(call: PendingCall) {
      return updateMcpAppCalls(() => persist(pendingCall.parse(call)))
    },
    release(call: PendingCall) {
      // A late acknowledgement can only remove its own file.
      const folder = call.legacy ? legacyDirectory : directory
      return updateMcpAppCalls(async () => {
        await unlink(join(folder, call.receipt)).catch(() => {
          throw unavailable()
        })
        // Unlink committed the release. A later sync failure cannot make a known result unknown.
        try {
          await rmdir(folder).catch(() => bestEffortFsyncDirectory(folder))
          await bestEffortFsyncDirectory(root)
        } catch {
          console.warn('[mcp-apps] Receipt removed, but cleanup may not survive a host crash.')
        }
      })
    }
  }
}
