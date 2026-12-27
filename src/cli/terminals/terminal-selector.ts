import type { RuntimeClient } from '../runtime/client'
import { getPresentStringFlag } from '../arguments/flags'
import { getBrowserWorktreeSelector } from '../workspace-selection/workspace-selector'
import { resolveRecipientReference } from '../tab-reference/copied-tab-reference'

export async function getTerminalHandle(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<string> {
  const explicit = getPresentStringFlag(flags, 'terminal')
  if (explicit) {
    // A chat goes on as its `orca_session_id:` address, so the host says it is not a terminal.
    return await resolveRecipientReference(client, explicit, { flag: '--terminal' })
  }
  const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
  const response = await client.call<{ handle: string }>('terminal.resolveActive', { worktree })
  return response.result.handle
}
