import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { listedModelDescribing } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { optionCatalogAgent } from '../../../shared/agent-session/options/option-catalog-agent'
import { antigravityListedFamilySelection } from '../../acp/acp-dialects/antigravity-dialect'
import { CURSOR_ACP_DIALECT } from '../../acp/acp-dialects/cursor-dialect'
import { DSH_ACP_DIALECT } from '../../acp/acp-dialects/dsh-dialect'
import { QODER_CN_ACP_DIALECT } from '../../acp/acp-dialects/qoder-cn-dialect'

export type ListedModelMatch = { row: AgentSessionModelOption; impliedEffort?: string }

/** Single source of truth for matching a requested model ID against a provider's listed rows. */
export function matchListedModel(
  agent: string,
  modelId: string,
  models: readonly AgentSessionModelOption[],
  verifiedIds?: readonly string[]
): ListedModelMatch | null {
  const catalogAgent = optionCatalogAgent(agent)
  const verified = verifiedIds ? models.filter((row) => verifiedIds.includes(row.id)) : models
  const findById = (id: string | undefined) =>
    id ? verified.find((row) => row.id === id) : undefined
  const exact = findById(modelId)
  if (exact) {
    return { row: exact }
  }
  if (catalogAgent === 'claude') {
    const row = listedModelDescribing(models, verifiedIds, modelId)
    return row ? { row } : null
  }
  if (catalogAgent === 'antigravity') {
    const selected = antigravityListedFamilySelection({ model: modelId }, verified)
    const row = findById(selected?.model)
    return row ? { row, ...(selected?.effort ? { impliedEffort: selected.effort } : {}) } : null
  }
  if (catalogAgent === 'cursor') {
    const mapped = findById(CURSOR_ACP_DIALECT.chatModelIds?.get(modelId))
    if (mapped) {
      return { row: mapped }
    }
    const resolved = CURSOR_ACP_DIALECT.unlistedChatModel?.(modelId, verified)
    const row = findById(resolved?.model)
    return row ? { row, ...(resolved?.effort ? { impliedEffort: resolved.effort } : {}) } : null
  }
  if (catalogAgent === 'dsh' || catalogAgent === 'qoder-cn') {
    const dialect = catalogAgent === 'dsh' ? DSH_ACP_DIALECT : QODER_CN_ACP_DIALECT
    const row = findById(dialect.unlistedChatModel?.(modelId, verified)?.model)
    return row ? { row } : null
  }
  return null
}

export const isListedModel = (
  agent: string,
  modelId: string,
  models: readonly AgentSessionModelOption[],
  options?: { allowClaudeDefaultAlias?: boolean }
): boolean =>
  (options?.allowClaudeDefaultAlias === true &&
    optionCatalogAgent(agent) === 'claude' &&
    modelId === 'default') ||
  matchListedModel(agent, modelId, models) !== null
