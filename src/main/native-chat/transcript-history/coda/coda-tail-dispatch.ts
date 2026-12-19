import { readOpenCodeNativeChatTranscriptTail } from '../opencode/transcript-opencode'
import { readCodaNativeChatTranscriptTail } from './transcript-coda'
import { resolveNativeChatTranscriptAgent } from '../../../../shared/native-chat/native-chat-agent-support'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { ResolveSessionFileOptions } from '../../session-file-resolver'
import type {
  NativeChatMessage,
  NativeChatTurnLifecycle
} from '../../../../shared/native-chat/native-chat-types'

type TailArgs = ResolveSessionFileOptions & {
  agent: AgentType
  sessionId: string
  transcriptPath?: string
  filePath?: string
  limit: number
  beforeOffset?: number
  sourceOrder?: boolean
}

type TailResult =
  | {
      messages: NativeChatMessage[]
      lifecycle?: NativeChatTurnLifecycle
      hasMore: boolean
      beforeOffset: number
    }
  | { error: string; notFound?: true }

/** Dispatches the SQLite-backed transcript agents (opencode, coda); null falls through. */
export function readSqliteAgentTailIfMatched(
  agent: AgentType,
  args: TailArgs,
  signal: AbortSignal | undefined
): Promise<TailResult> | null {
  if (agent === 'coda') {
    return readCodaNativeChatTranscriptTail(args, signal)
  }
  if (resolveNativeChatTranscriptAgent(agent) === 'opencode') {
    return readOpenCodeNativeChatTranscriptTail(
      { ...args, agent: agent === 'zcode' ? 'zcode' : undefined },
      {},
      signal
    )
  }
  return null
}
