import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

export const MODEL = 'gpt-6.3-astra'
export const LEVELS_TO_XHIGH = ['low', 'medium', 'high', 'xhigh']
export const LEVELS = [...LEVELS_TO_XHIGH, 'max']

export async function codexHost(
  row: Record<string, unknown> | null,
  saved: Record<string, string>,
  openedEffort = 'minimal'
) {
  const store = new AgentModelCatalogStore()
  const { models } = await listCodexModelPages(async () => ({
    data: row ? [{ model: MODEL, ...row }] : [],
    nextCursor: null
  }))
  store.recordSuccess('account', 'codex', { models, origin: 'probe', complete: true }, 'discovery')
  const sent: { method: string; params?: Record<string, unknown> }[] = []
  const request: CodexTurnHost['connection']['request'] = async (method, params) => {
    sent.push({ method, params })
    return { turn: { id: 'turn' } }
  }
  const host = {
    threadId: 'thread',
    options: new Map(Object.entries(saved)),
    reportedOptions: { model: MODEL, effort: openedEffort },
    appliedTurnOptions: { model: MODEL, effort: openedEffort },
    appliedTurnInputOptions: { ...saved },
    catalogAccess: { store, fingerprint: 'account', accountHomePath: '/codex' },
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: { request }
  } satisfies CodexTurnHost
  return { host, sent }
}

export function row(levels: string[], defaultReasoningEffort?: string) {
  return {
    supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort
  }
}
