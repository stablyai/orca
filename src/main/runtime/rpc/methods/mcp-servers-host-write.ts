import type { McpServer } from '../../../../shared/mcp-servers/mcp-servers'
import { botToolsEpoch } from '../../../bots/bot-tools-revision'
import { mcpHostListFolder } from '../../../mcp-servers/mcp-host-list-folder'
import { sharedMcpProcesses } from '../../../mcp-servers/shared-process/shared-mcp-processes'
import type { RpcContext } from '../core'

/** The list's last epoch told to clients: concurrent calls that see the same write tell them once. */
let announcedEpoch: number | null = null

/**
 * Runs `work`. A change (`true`) also tells every other client to re-read the list; `'written'`
 * does only when the list was written since the call began and no other call has told them of that
 * write yet, so work that wrote and then failed still tells them.
 */
export async function onHost<T>(
  context: RpcContext,
  work: () => Promise<T>,
  changes: boolean | 'written' = false
): Promise<T> {
  const folder = mcpHostListFolder()
  const epoch = botToolsEpoch(folder)
  let done = false
  try {
    const result = await work()
    done = true
    return result
  } finally {
    const now = botToolsEpoch(folder)
    const written = now !== epoch && now !== announcedEpoch
    if (changes === 'written' ? written : changes && done) {
      announcedEpoch = now
      context.runtime.notifyMcpServersChanged()
      // A shared server removed, unshared or edited stops now, not on its next request.
      void sharedMcpProcesses.reconcile(folder).catch(() => {})
    }
  }
}

export const changed = (server: McpServer) => ({ server })
