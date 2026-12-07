import { knowledgeRemoteNativeContext } from './knowledge-remote-native-context'
import { z } from 'zod'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  knowledgeSessionIndexBasis,
  assertKnowledgeSessionIndexCurrent
} from './knowledge-session-index-basis'
import { knowledgeContextTextSchema } from '../../shared/knowledge/knowledge-memory-context'
import { messageWords } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { knowledgeRemoteCalls } from './knowledge-remote-runtime'

export async function knowledgeRemoteHostContext(
  runtime: OrcaRuntimeService,
  sessionId: string,
  includeIndex: boolean,
  opening?: AgentJournalMessageItem,
  signal?: AbortSignal,
  options: { turn?: boolean; heldIndexKey?: string } = {}
): Promise<{ context: { text: string; indexKey?: string } | null } | null> {
  const remote = knowledgeRemoteNativeContext(runtime, sessionId, signal)
  if (!remote) {
    return null
  }
  const { captured, record } = remote
  const basis = await knowledgeSessionIndexBasis(runtime, record, signal)
  const value = await knowledgeRemoteCalls(runtime).submit(
    {
      operation: options.turn ? 'turnContext' : 'sessionContext',
      input: {
        ...basis,
        includeIndex,
        includeRecall: options.turn === true,
        ...(options.heldIndexKey ? { heldIndexKey: options.heldIndexKey } : {}),
        message: opening ? messageWords(opening).slice(0, 100000) : ''
      }
    },
    captured
  )
  await assertKnowledgeSessionIndexCurrent(runtime, sessionId, basis.contextKey, signal)
  captured.assertCurrent()
  if (options.turn) {
    return { context: knowledgeContextTextSchema.nullable().parse(value) }
  }
  const text = z.string().max(2_000_000).nullable().parse(value)
  return { context: text ? { text } : null }
}
