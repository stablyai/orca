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

/** The chat created this Pi session and has only resumed it since, so its journal holds all of it. */
export function piSessionBornInChat(chain: AgentSessionProviderHandleChain): boolean {
  const file = chain.at(-1)?.handle.nativeId
  for (const link of chain.toReversed()) {
    if (link.handle.transport !== 'jsonl-rpc' || link.handle.agent !== 'pi') {
      return false
    }
    if (link.handle.nativeId !== file || (link.origin !== 'resumed' && link.origin !== 'created')) {
      return false
    }
    if (link.origin === 'created') {
      return true
    }
  }
  return false
}
