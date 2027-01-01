import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { AgentConversationCopyError } from '../native-chat/conversation-adoption/agent-conversation-copy-error'
import {
  isCodexAppServerUnsupportedError,
  type CodexAppServerRpc
} from './app-server/codex-app-server-session'
import { codexForkModelOverrides } from './codex-fork-model-overrides'

/** Forks an active Codex thread at its current tip without cutting to a settled reply checkpoint. */
export async function forkCodexCurrentTipRpc(args: {
  rpc: CodexAppServerRpc
  cwd: string
  providerSessionId: string
  model: string | undefined
  signal: AbortSignal
  onDispatched: () => void
}): Promise<{ sessionId: string }> {
  const { rpc, cwd, providerSessionId, model, signal, onDispatched } = args
  let metadata: Record<string, unknown> | null | undefined
  try {
    metadata = asRecord(
      asRecord(
        await rpc.request('thread/read', {
          threadId: providerSessionId,
          includeTurns: false
        })
      )?.thread
    )
  } catch (error) {
    if (!isCodexAppServerUnsupportedError(error)) {
      throw error
    }
  }
  rpc.signal?.throwIfAborted()
  signal.throwIfAborted()
  onDispatched()
  const fork = asRecord(
    await rpc.request('thread/fork', {
      threadId: providerSessionId,
      excludeTurns: true,
      cwd,
      threadSource: 'user',
      ...codexForkModelOverrides(model, metadata ?? undefined)
    })
  )
  const id = asRecord(fork?.thread)?.id
  if (typeof id !== 'string' || !id.trim() || id === providerSessionId) {
    throw new AgentConversationCopyError('Codex could not verify the forked session.')
  }
  return { sessionId: id }
}
