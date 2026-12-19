import type { McpAppChatOutcomes } from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import {
  type HeldMcpAppChats,
  unassignedMcpAppSlot,
  mcpAppCallDirectoryName,
  mcpAppCallOwner,
  mcpAppOutcomeRoot,
  updateMcpAppCalls
} from './mcp-app-call-directories'
import { nativeChatScratchFolderName } from '../conversation-files/native-chat-scratch-folder'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { agentSessionAttachmentStoreRoot } from '../agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'

const pendingCall = lazyZodSchema(() =>
  z.object({
    receipt: z.string().uuid(),
    tool: z.string().min(1).max(512),
    startedAt: z.number().int().nonnegative().optional(),
    attemptId: z.string().uuid().optional(),
    mobileOwner: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
  })
)
export type PendingCall = z.infer<typeof pendingCall> & { legacy?: boolean }
export type McpAppCallKey = { sessionId: string; view: string; restrictedDevice?: string }

export class McpAppReceiptRollbackFailed extends Error {}

const unavailable = () => new Error('Cannot verify stored tool calls. Check the host storage.')
const MAX_PENDING_PER_CHAT = 4096
const hostRoots = new WeakMap<object, string>()

export function bindMcpAppOutcomeStore(host: object, stateDirectory: string) {
  hostRoots.set(host, agentSessionAttachmentStoreRoot(stateDirectory))
}

// Hold the lineage lock from this disk check through the tombstone, including after restart.
export async function canForgetMcpAppCalls(host: object, sessionIds: readonly string[]) {
  const storeRoot = hostRoots.get(host) ?? getAgentSessionAttachmentStore()?.rootDir
  if (!storeRoot) {
    return true
  }
  const owners = new Set(sessionIds.map((id) => nativeChatScratchFolderName(id)))
  const root = mcpAppOutcomeRoot(storeRoot)
  try {
    for (const name of await files(root)) {
      const owner = mcpAppCallOwner(name)
      if (owner && owners.has(owner) && (await files(join(root, name))).length > 0) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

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

async function readAt(folder: string, legacy = false): Promise<PendingCall | null> {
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
      return { ...saved, legacy }
    }
  } catch {
    throw unavailable()
  }
  throw unavailable()
}

async function releaseAt(folder: string, receipt: string, root: string) {
  await unlink(join(folder, receipt)).catch(() => {
    throw unavailable()
  })
  // Unlink committed the release. A later sync failure cannot make a known result unknown.
  try {
    await rmdir(folder).catch(() => bestEffortFsyncDirectory(folder))
    await bestEffortFsyncDirectory(root)
  } catch {
    console.warn('[mcp-apps] Receipt removed, but cleanup may not survive a host crash.')
  }
}

function attachmentRoot() {
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    throw unavailable()
  }
  return store.rootDir
}

export type ChatCallRequest = (
  | { inspectChatOutcomes: true; after?: string }
  | { acknowledgeChatOutcome: string; slot: string }
) & { unassigned?: true }

// An unassigned receipt is never attributed to the chat that opened the review panel.
export async function recoverChatCalls(
  sessionId: string,
  request: ChatCallRequest,
  active: ReadonlySet<string>,
  check: () => void,
  heldChats?: HeldMcpAppChats
): Promise<McpAppChatOutcomes> {
  const root = mcpAppOutcomeRoot(attachmentRoot())
  const owner = nativeChatScratchFolderName(sessionId)
  const unassigned = unassignedMcpAppSlot(heldChats)
  const folderName = (slot: string) => {
    if (request.unassigned && unassigned(slot)) {
      return slot
    }
    if (!request.unassigned && /^[a-f0-9]{32}$/.test(slot)) {
      return mcpAppCallDirectoryName(sessionId, slot)
    }
    throw unavailable()
  }
  if ('acknowledgeChatOutcome' in request) {
    const id = folderName(request.slot)
    await updateMcpAppCalls(request.unassigned ? (mcpAppCallOwner(id) ?? id) : owner, async () => {
      const folder = join(root, id)
      const call = await readAt(folder)
      check()
      if (request.unassigned && !unassignedMcpAppSlot(heldChats)(id)) {
        throw unavailable()
      }
      if (!call || call.receipt !== request.acknowledgeChatOutcome || active.has(call.receipt)) {
        throw new Error('The tool call is running or has changed. Check again.')
      }
      await releaseAt(folder, call.receipt, root)
    })
    return { calls: [] }
  }
  const entries = await files(root)
  const slots = entries
    .filter((id) => (request.unassigned ? unassigned(id) : mcpAppCallOwner(id) === owner))
    .map((id) => (request.unassigned ? id : id.slice(owner.length + 1)))
    .filter((slot) => !request.after || slot > request.after)
    .sort()
  const page = slots.slice(0, 12)
  const calls: McpAppChatOutcomes['calls'] = []
  let unreadable = false
  for (const slot of page) {
    const call = await readAt(join(root, folderName(slot))).catch(() => {
      unreadable = true
      return null
    })
    if (call) {
      const { receipt, tool, startedAt } = call
      calls.push({ slot, receipt, tool, startedAt, running: active.has(receipt) })
    }
  }
  let hasUnassigned = false
  if (!request.unassigned) {
    for (const id of entries) {
      if (unassigned(id) && (await files(join(root, id)).catch(() => null))?.length !== 0) {
        hasUnassigned = true
        break
      }
    }
  }
  check()
  if (request.unassigned && !page.every(unassignedMcpAppSlot(heldChats))) {
    throw unavailable()
  }
  return {
    calls,
    unreadable,
    ...(hasUnassigned && { hasUnassigned }),
    next: slots.length > page.length ? page.at(-1) : undefined
  }
}

export function mcpAppCallRecord({ sessionId, view, restrictedDevice }: McpAppCallKey) {
  // Keep the original on-disk owner field so older hosts still enforce the device check.
  const mobileOwner =
    restrictedDevice === undefined
      ? undefined
      : createHash('sha256').update(restrictedDevice).digest('hex')
  // Non-upload directories are outside the attachment sweep. No call arguments or results on disk.
  const storeRoot = attachmentRoot()
  const root = mcpAppOutcomeRoot(storeRoot)
  const hash = createHash('sha256').update(view).digest('hex')
  const legacyDirectory = join(root, hash)
  const id = mcpAppCallDirectoryName(sessionId, hash)
  const directory = join(root, id)

  async function persist(call: PendingCall) {
    // A crash after unlink may leave an empty directory. Windows cannot rename over it.
    const owner = nativeChatScratchFolderName(sessionId)
    const entries = (await files(root)).filter((name) => mcpAppCallOwner(name) === owner)
    if (entries.includes(id)) {
      await rmdir(directory).catch(() => {
        throw unavailable()
      })
      entries.splice(entries.indexOf(id), 1)
    }
    if (entries.length >= MAX_PENDING_PER_CHAT) {
      let count = entries.length
      for (const name of entries) {
        if ((await files(join(root, name))).length === 0) {
          await rmdir(join(root, name)).catch(() => {})
          count--
          if (count < MAX_PENDING_PER_CHAT) {
            break
          }
        }
      }
      if (count >= MAX_PENDING_PER_CHAT) {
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
          await unlink(join(directory, call.receipt)).catch((cause: unknown) => {
            if (!(cause instanceof Error && 'code' in cause && cause.code === 'ENOENT')) {
              throw new McpAppReceiptRollbackFailed('Cannot remove the unsent receipt.', { cause })
            }
          })
          await rmdir(directory).catch(() => {})
          throw error
        }
      } catch (error) {
        await unlink(file).catch(() => {})
        await rmdir(stage).catch(() => {})
        throw error
      }
    } catch (cause) {
      if (cause instanceof McpAppReceiptRollbackFailed) {
        throw cause
      }
      throw new Error(
        'Tool not dispatched. Check host storage and unconfirmed calls before retrying.',
        { cause }
      )
    }
  }

  return {
    async read() {
      const call = (await readAt(directory)) ?? (await readAt(legacyDirectory, true))
      if (call && mobileOwner && call.mobileOwner !== mobileOwner) {
        throw new Error('Check the previous app call on the original device or the host computer.')
      }
      return call
    },
    hold(call: PendingCall) {
      return updateMcpAppCalls(nativeChatScratchFolderName(sessionId), () =>
        persist(pendingCall.parse({ ...call, mobileOwner }))
      )
    },
    release(call: PendingCall, check?: () => void) {
      // A late acknowledgement can only remove its own file.
      const folder = call.legacy ? legacyDirectory : directory
      return updateMcpAppCalls(
        call.legacy ? hash : nativeChatScratchFolderName(sessionId),
        async () => {
          check?.()
          await releaseAt(folder, call.receipt, root)
        }
      )
    }
  }
}
