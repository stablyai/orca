import { join } from 'node:path'
import { nativeChatScratchFolderName } from '../conversation-files/native-chat-scratch-folder'

export function mcpAppOutcomeRoot(attachmentRoot: string) {
  return join(attachmentRoot, 'mcp-app-outcomes')
}

export function mcpAppCallDirectoryName(sessionId: string, viewHash: string) {
  return `${nativeChatScratchFolderName(sessionId)}-${viewHash.slice(0, 32)}`
}

// Never infer an owner for a receipt from the older view-only layout.
export function mcpAppCallOwner(name: string) {
  return /^([a-f0-9]{32})-[a-f0-9]{32}$/.exec(name)?.[1]
}

export type HeldMcpAppChats = () => readonly string[] | null

// Only a complete roster (including unreadable chats) can prove a receipt has lost its chat.
export function unassignedMcpAppSlot(heldChats?: HeldMcpAppChats) {
  const sessions = heldChats?.()
  const owners = sessions && new Set(sessions.map(nativeChatScratchFolderName))
  return (id: string) => {
    const owner = mcpAppCallOwner(id)
    return owner ? !!owners && !owners.has(owner) : /^[a-f0-9]{64}$/.test(id)
  }
}

const writing = new Map<string, Promise<void>>()

// Serialize publication and cleanup, never discovery or provider work.
export async function updateMcpAppCalls<T>(owner: string, operation: () => Promise<T>): Promise<T> {
  const next = (writing.get(owner) ?? Promise.resolve()).then(operation)
  const settled = next.then(
    () => {},
    () => {}
  )
  writing.set(owner, settled)
  try {
    return await next
  } finally {
    if (writing.get(owner) === settled) {
      writing.delete(owner)
    }
  }
}
