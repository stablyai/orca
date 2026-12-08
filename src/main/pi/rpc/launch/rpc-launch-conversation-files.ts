// Split from rpc-launch-resolution.ts to keep it under the max-lines limit.
import type { AgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** Follow resumes and directory forks to the original session; forks preserve entry IDs. */
export function piConversationFiles(chain: AgentSessionProviderHandleChain): string[] {
  const files: string[] = []
  for (const link of chain.toReversed()) {
    if (link.handle.transport !== 'jsonl-rpc' || link.handle.agent !== 'pi') {
      break
    }
    files.push(link.handle.nativeId)
    if (link.origin !== 'resumed' && link.origin !== 'forked') {
      break
    }
  }
  return files
}
