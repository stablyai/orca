import type { AgentSessionOptionChoice } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { CLAUDE_SESSION_OPTION_CATALOG } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import type { CatalogModel } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  claudeCliModelLabel,
  claudeListedModelLabel,
  claudeListingRows
} from '../../../../shared/agent-session/options/model-catalog/claude-model-list-probe'
import {
  baseModelId,
  hasWindowSuffix,
  modelWindowSuffix
} from '../../../../shared/agent-session/options/model-catalog/model-id-label'

export type ListedModel = AgentSessionModelOption & { resolvedModel: string | null }

export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function effortLabel(value: string): string {
  return value === 'xhigh' ? 'Extra high' : `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}

function listedEfforts(row: Record<string, unknown>): AgentSessionOptionChoice[] {
  return row.supportsEffort === true && Array.isArray(row.supportedEffortLevels)
    ? row.supportedEffortLevels.flatMap((value) => {
        const effort = text(value)
        return effort ? [{ value: effort, label: effortLabel(effort) }] : []
      })
    : []
}

export function isCompleteClaudeModelListing(value: unknown): boolean {
  const rows = record(value)?.models
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every((value) => text(record(value)?.value) !== null)
  )
}

function cliLabel(row: Record<string, unknown>, fallback: string): string {
  const displayName = text(row.displayName)
  return displayName ? claudeCliModelLabel(displayName) : fallback
}

function listedRow(row: Record<string, unknown>, id: string, label: string): ListedModel {
  const description = text(row.description)
  const supportsFastMode =
    typeof row.supportsFastMode === 'boolean' ? row.supportsFastMode : undefined
  const supportsAutoMode =
    typeof row.supportsAutoMode === 'boolean' ? row.supportsAutoMode : undefined
  return {
    id,
    label,
    ...(description ? { description } : {}),
    isDefault: false,
    efforts: listedEfforts(row),
    ...(row.supportsEffort !== false &&
    (row.supportsEffort !== true ||
      !Array.isArray(row.supportedEffortLevels) ||
      row.supportedEffortLevels.some((value) => text(value) === null))
      ? { effortsKnown: false as const }
      : {}),
    ...(supportsFastMode !== undefined ? { supportsFastMode } : {}),
    ...(supportsAutoMode !== undefined ? { supportsAutoMode } : {}),
    resolvedModel: text(row.resolvedModel)
  }
}

export function listedModels(value: unknown): ListedModel[] {
  const response = record(value)
  const entries = (Array.isArray(response?.models) ? response.models : []).flatMap((item) => {
    const row = record(item)
    const id = text(row?.value)
    return row && id && row.disabled !== true ? [listedRow(row, id, cliLabel(row, id))] : []
  })
  return claudeListingRows(entries).map(({ entry, id, label, isDefault, resolvedModel }) => ({
    ...entry,
    id,
    label,
    isDefault,
    resolvedModel: resolvedModel ?? null
  }))
}

/** Keeps a configured window-suffixed model selectable when list_models only returns its base row. */
export function withConfiguredWindowModel(
  models: readonly ListedModel[],
  configuredModel: string | undefined
): ListedModel[] {
  if (
    !configuredModel ||
    !modelWindowSuffix(configuredModel) ||
    models.some((row) => row.id === configuredModel || row.resolvedModel === configuredModel)
  ) {
    return [...models]
  }
  const baseIndex = models.findIndex(
    (row) => baseModelId(row.id) === baseModelId(configuredModel) && !hasWindowSuffix(row.id)
  )
  if (baseIndex === -1) {
    return [...models]
  }
  const base = models[baseIndex]
  const derived: ListedModel = {
    id: configuredModel,
    label: claudeListedModelLabel(configuredModel),
    isDefault: true,
    efforts: base.efforts,
    ...(base.effortsKnown === false ? { effortsKnown: false as const } : {}),
    ...(base.supportsFastMode !== undefined ? { supportsFastMode: base.supportsFastMode } : {}),
    ...(base.supportsAutoMode !== undefined ? { supportsAutoMode: base.supportsAutoMode } : {}),
    resolvedModel: configuredModel
  }
  const next = models.map((row) => (row.isDefault ? { ...row, isDefault: false } : row))
  next.splice(baseIndex, 0, derived)
  return next
}

export function matchListedModel(
  models: readonly ListedModel[],
  modelId: string
): ListedModel | undefined {
  return models.find(
    (model) =>
      model.id === modelId ||
      model.resolvedModel === modelId ||
      (modelId === 'default' && model.isDefault)
  )
}

function seedEfforts(model: CatalogModel): AgentSessionOptionChoice[] {
  const effort = model.options.find((option) => option.id === 'effort')
  return effort?.kind.type === 'select' ? effort.kind.choices : []
}

export function seedModels(): ListedModel[] {
  return CLAUDE_SESSION_OPTION_CATALOG.models.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.description ? { description: model.description } : {}),
    isDefault: model.isDefault === true,
    efforts: seedEfforts(model),
    resolvedModel: null
  }))
}

export function currentModelIsDefaulted(reportedModel: string | undefined): boolean {
  return !reportedModel || reportedModel === 'default'
}
