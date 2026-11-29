import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

/** null effort means config sets none; absent means a session pick obscured config. */
export type AgentModelCatalogConfiguredChoice = {
  modelId: string
  sameModelIds?: string[]
  effort?: string | null
}

/** CLI-resolved account default from a workspace without project overrides. */
export type AgentModelCatalogConfiguredDefault = {
  modelId: string
  sameModelIds?: string[]
  effort?: string
  at: number
}

/** The listed row a configured model runs: an exact row first, else the row a configured alias
 *  resolves to. Its alias rows run the same model, so a chat saved on one shows the configured effort. */
export function configuredCatalogChoice(
  models: readonly AgentSessionModelOption[],
  configuredModel: string | undefined
): { modelId: string; sameModelIds?: string[] } | undefined {
  if (!configuredModel) {
    return undefined
  }
  const namedRow =
    models.find((row) => row.id === configuredModel) ??
    models.find((row) => row.resolvedModel === configuredModel)
  const configuredRow =
    (namedRow?.resolvedModel && namedRow.resolvedModel !== namedRow.id
      ? models.find((row) => row.id === namedRow.resolvedModel)
      : undefined) ?? namedRow
  const modelId = configuredRow?.id ?? configuredModel
  const sameModelIds = models
    .filter((row) => row.id !== modelId && row.resolvedModel === modelId)
    .map((row) => row.id)
  return { modelId, ...(sameModelIds.length > 0 ? { sameModelIds } : {}) }
}

/** Preserve effort for the same model when a session pick obscures its configured value. */
export function configuredDefaultFacts(
  choice: AgentModelCatalogConfiguredChoice | null,
  previous: AgentModelCatalogConfiguredDefault | null = null
): Omit<AgentModelCatalogConfiguredDefault, 'at'> | null {
  if (!choice) {
    return null
  }
  const effort =
    choice.effort === undefined
      ? previous?.modelId === choice.modelId
        ? previous.effort
        : undefined
      : (choice.effort ?? undefined)
  return {
    modelId: choice.modelId,
    ...(choice.sameModelIds?.length ? { sameModelIds: [...choice.sameModelIds] } : {}),
    ...(effort ? { effort } : {})
  }
}
