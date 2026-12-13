import type { AcpModelVariantFamilies, AcpListedModelChoice } from '../acp/acp-dialects/acp-dialect'

function split(id: string): { model: string; effort: string } | null {
  const match = /^(.*)\/(low|medium|high|xhigh|max)$/.exec(id)
  return match ? { model: match[1], effort: match[2] } : null
}

function variants(family: string, models: readonly AcpListedModelChoice[]) {
  return models.flatMap((row) => {
    const selection = split(row.id)
    return selection?.model === family ? [{ row, ...selection }] : []
  })
}

export const TRAE_MODEL_VARIANTS: AcpModelVariantFamilies = {
  collapseChoices(models) {
    const choices = new Map<string, AcpListedModelChoice>()
    for (const row of models) {
      const selection = split(row.id)
      const id = selection?.model ?? row.id
      if (!choices.has(id)) {
        choices.set(id, {
          ...row,
          id,
          label: selection
            ? row.label.replace(/\s*\((?:low|medium|high|xhigh|max)\)$/i, '')
            : row.label
        })
      }
    }
    return [...choices.values()]
  },
  splitCurrent(modelId, models) {
    return models.some((row) => row.id === modelId) ? split(modelId) : null
  },
  resolveModelId(family, effort, models, current) {
    if (models.some((row) => row.id === family) && !variants(family, models).length) {
      return family
    }
    const choices = variants(family, models)
    const selected = effort ?? (current ? split(current)?.effort : undefined)
    return (
      choices.find((row) => row.effort === selected)?.row.id ??
      (effort === undefined ? (choices[0]?.row.id ?? null) : null)
    )
  },
  efforts(family, models) {
    const choices = variants(family, models)
    return choices.length
      ? {
          efforts: choices.map(({ effort }) => ({ value: effort, label: effort })),
          defaultEffort: choices[0].effort
        }
      : undefined
  }
}
