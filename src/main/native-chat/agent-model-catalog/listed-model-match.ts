import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { listedModelDescribing } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { antigravityListedFamilySelection } from '../../acp/acp-dialects/antigravity-dialect'
import { CURSOR_ACP_DIALECT } from '../../acp/acp-dialects/cursor-dialect'
import { DSH_ACP_DIALECT } from '../../acp/acp-dialects/dsh-dialect'
import { QODER_CN_ACP_DIALECT } from '../../acp/acp-dialects/qoder-cn-dialect'
import { QODER_ACP_DIALECT } from '../../acp/acp-dialects/qoder-dialect'

export type ListedModelMatch = {
  row: AgentSessionModelOption
  impliedEffort?: string
  impliedFastMode?: boolean
}

/** Matches a requested model ID against verified listed rows for a provider catalog agent. */
export function matchListedModel(
  agent: string,
  modelId: string,
  models: readonly AgentSessionModelOption[]
): ListedModelMatch | null {
  const find = (id: string | undefined) => (id ? models.find((row) => row.id === id) : undefined)
  const exact = find(modelId)
  if (exact) {
    return { row: exact }
  }
  if (agent === 'claude') {
    const row = listedModelDescribing(models, undefined, modelId)
    return row ? { row } : null
  }
  if (agent === 'antigravity') {
    const selected = antigravityListedFamilySelection({ model: modelId }, models)
    const row = find(selected?.model)
    return row ? { row, ...(selected?.effort ? { impliedEffort: selected.effort } : {}) } : null
  }
  if (agent === 'cursor') {
    const mapped = find(CURSOR_ACP_DIALECT.chatModelIds?.get(modelId))
    const res = mapped ? null : CURSOR_ACP_DIALECT.unlistedChatModel?.(modelId, models)
    const row = mapped ?? find(res?.model)
    return row
      ? {
          row,
          ...(res?.effort ? { impliedEffort: res.effort } : {}),
          ...(res?.fastMode === 'true' ? { impliedFastMode: true } : {})
        }
      : null
  }
  if (agent === 'dsh' || agent === 'qoder' || agent === 'qoder-cn') {
    const dialect =
      agent === 'dsh'
        ? DSH_ACP_DIALECT
        : agent === 'qoder'
          ? QODER_ACP_DIALECT
          : QODER_CN_ACP_DIALECT
    const row = find(dialect.unlistedChatModel?.(modelId, models)?.model)
    return row ? { row } : null
  }
  return null
}
