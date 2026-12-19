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

const writing = new Map<string, Promise<void>>()

// Serialize publication and cleanup, never discovery or provider work.
export async function updateMcpAppCalls(
  owner: string,
  operation: () => Promise<void>
): Promise<void> {
  const next = (writing.get(owner) ?? Promise.resolve()).then(operation)
  const settled = next.catch(() => {})
  writing.set(owner, settled)
  try {
    await next
  } finally {
    if (writing.get(owner) === settled) {
      writing.delete(owner)
    }
  }
}
