import {
  ANTIGRAVITY_FALLBACK_MODEL_IDS,
  isConcreteAntigravityModel
} from './antigravity-model-pricing'
import { protoNumberAt, protoTextAt, type ProtoFields } from './antigravity-protobuf'

export type DecodedAntigravityMetadata = {
  model: string
  modelId: number
  timestampMs: number | null
  usages: ProtoFields[]
}

export type DeduplicatedAntigravityUsageCandidate = {
  timestampMs: number
  timestampQuality: number
  model: string
  modelId: number
  modelQuality: number
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  keys: readonly string[]
  order: number
}

export function buildDeduplicatedAntigravityCandidates(
  generations: readonly { idx: number; entry: DecodedAntigravityMetadata }[],
  steps: readonly { idx: number; entry: DecodedAntigravityMetadata }[],
  trajectoryTimestampMs: number | null,
  fallbackTimestampMs: number,
  learnedModels: ReadonlyMap<number, string>
): DeduplicatedAntigravityUsageCandidate[] {
  const generationByIdx = new Map(generations.map(({ idx, entry }) => [idx, entry]))
  const raw: DeduplicatedAntigravityUsageCandidate[] = []
  let order = 0

  for (const [source, entries] of [
    ['generation', generations],
    ['step', steps]
  ] as const) {
    for (const { idx, entry } of entries) {
      for (const usage of entry.usages) {
        const modelId = protoNumberAt(usage, 1) || entry.modelId
        const matchingGen = source === 'step' ? generationByIdx.get(idx) : undefined
        const matches = (meta: DecodedAntigravityMetadata): boolean =>
          modelId === 0 || meta.modelId === 0 || meta.modelId === modelId
        const entryModel = matches(entry) ? entry.model : ''
        const genModel = matchingGen && matches(matchingGen) ? matchingGen.model : ''
        const inlineModel =
          (isConcreteAntigravityModel(entryModel) ? entryModel : '') ||
          (isConcreteAntigravityModel(genModel) ? genModel : '') ||
          entryModel ||
          genModel
        const resolvedModel =
          (isConcreteAntigravityModel(inlineModel) ? inlineModel : '') ||
          learnedModels.get(modelId) ||
          ANTIGRAVITY_FALLBACK_MODEL_IDS[modelId] ||
          inlineModel

        const uncachedInputTokens = protoNumberAt(usage, 2)
        const cacheWriteTokens = protoNumberAt(usage, 4)
        const cacheReadTokens = protoNumberAt(usage, 5)
        const thinkingTokens = protoNumberAt(usage, 9)
        const textOutputTokens = protoNumberAt(usage, 10)
        const outputTokens = Math.max(protoNumberAt(usage, 3), thinkingTokens + textOutputTokens)
        const reasoningOutputTokens = Math.min(outputTokens, thinkingTokens)

        if (uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0) {
          continue
        }

        const keys = ([11, 12, 7] as const).flatMap((field) => {
          const id = protoTextAt(usage, field)
          return id ? [`${field}:${id}`] : []
        })

        const modelQuality = isConcreteAntigravityModel(inlineModel)
          ? 4
          : learnedModels.has(modelId)
            ? 3
            : Object.hasOwn(ANTIGRAVITY_FALLBACK_MODEL_IDS, modelId)
              ? 2
              : resolvedModel
                ? 1
                : 0

        raw.push({
          timestampMs: entry.timestampMs ?? trajectoryTimestampMs ?? fallbackTimestampMs,
          timestampQuality: entry.timestampMs !== null ? 2 : trajectoryTimestampMs !== null ? 1 : 0,
          model: resolvedModel,
          modelId,
          modelQuality,
          uncachedInputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          outputTokens,
          reasoningOutputTokens,
          keys,
          order: order++
        })
      }
    }
  }

  // Merge step and gen_metadata rows that describe the same model call via shared request IDs.
  const parent = raw.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) {
      root = parent[root]
    }
    let current = index
    while (current !== root) {
      const next = parent[current]
      parent[current] = root
      current = next
    }
    return root
  }

  const byKey = new Map<string, number>()
  const merged = raw.map((candidate) => ({ ...candidate }))

  const unite = (left: number, right: number): void => {
    const a = find(left)
    const b = find(right)
    if (a === b) {
      return
    }
    const target = merged[a]
    const source = merged[b]
    const bestModel =
      source.modelQuality > target.modelQuality ||
      (source.modelQuality === target.modelQuality && source.model.length > target.model.length)
        ? source
        : target
    const bestTime = source.timestampQuality > target.timestampQuality ? source : target

    target.model = bestModel.model
    target.modelId = bestModel.modelId || target.modelId || source.modelId
    target.modelQuality = bestModel.modelQuality
    target.timestampMs = bestTime.timestampMs
    target.timestampQuality = bestTime.timestampQuality
    target.uncachedInputTokens = Math.max(target.uncachedInputTokens, source.uncachedInputTokens)
    target.cacheReadTokens = Math.max(target.cacheReadTokens, source.cacheReadTokens)
    target.cacheWriteTokens = Math.max(target.cacheWriteTokens, source.cacheWriteTokens)
    target.outputTokens = Math.max(target.outputTokens, source.outputTokens)
    target.reasoningOutputTokens = Math.max(
      target.reasoningOutputTokens,
      source.reasoningOutputTokens
    )
    target.order = Math.min(target.order, source.order)
    parent[b] = a
  }

  for (let index = 0; index < raw.length; index++) {
    for (const key of raw[index].keys) {
      const existing = byKey.get(key)
      if (existing !== undefined) {
        unite(existing, index)
      } else {
        byKey.set(key, index)
      }
    }
  }

  const result: DeduplicatedAntigravityUsageCandidate[] = []
  const seenKeyless = new Set<string>()
  for (let index = 0; index < merged.length; index++) {
    if (find(index) !== index) {
      continue
    }
    const item = merged[index]
    if (item.keys.length === 0) {
      const signature = [
        item.timestampMs,
        item.modelId,
        item.uncachedInputTokens,
        item.cacheReadTokens,
        item.cacheWriteTokens,
        item.outputTokens,
        item.reasoningOutputTokens
      ].join(':')
      if (seenKeyless.has(signature)) {
        continue
      }
      seenKeyless.add(signature)
    }
    result.push(item)
  }

  return result.sort((left, right) => left.order - right.order)
}
