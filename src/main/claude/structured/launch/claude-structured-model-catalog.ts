import type { AgentSessionOptionChoice } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { CLAUDE_SESSION_OPTION_CATALOG } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import type { CatalogModel } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  claudeAliasLabel,
  claudeCliModelLabel,
  claudeListedModelLabel
} from '../../../../shared/agent-session/options/model-catalog/claude-model-list-probe'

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

// Rows are keyed by the versioned model each entry runs, so a pick saves the
// same id the CLI reports after a turn. An alias that no row is keyed by follows them, under
// the CLI's own name unless a row already has it; the `default` entry only marks the default row.
export function listedModels(value: unknown): ListedModel[] {
  const response = record(value)
  const rows = (Array.isArray(response?.models) ? response.models : [])
    .map(record)
    .filter(
      (row): row is Record<string, unknown> =>
        row !== null && text(row.value) !== null && row.disabled !== true
    )
  const defaultResolvedModel = text(rows.find((row) => row.value === 'default')?.resolvedModel)
  const primary: ListedModel[] = []
  for (const row of [
    ...rows.filter((row) => row.value !== 'default'),
    ...rows.filter((row) => row.value === 'default')
  ]) {
    const value = text(row.value)!
    const id = text(row.resolvedModel) ?? value
    if (id === 'default' || primary.some((model) => model.id === id)) {
      continue
    }
    const label = id === value ? cliLabel(row, id) : claudeListedModelLabel(id)
    primary.push(listedRow(row, id, label))
  }
  const aliases: ListedModel[] = []
  for (const row of rows) {
    const value = text(row.value)!
    const listed = [...primary, ...aliases]
    if (value === 'default' || listed.some((model) => model.id === value)) {
      continue
    }
    const label = claudeAliasLabel(value, cliLabel(row, value), listed)
    aliases.push(listedRow(row, value, label))
  }
  return [
    ...primary.map((model) =>
      model.id === defaultResolvedModel ? { ...model, isDefault: true } : model
    ),
    ...aliases
  ]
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
