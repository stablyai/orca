/** A model a route source serves now, as its live sync read it. */
export type AgentModelRouteLiveModel = {
  /** The id routes launch with: the server's short alias where it names one. */
  id: string
  /** Where the weights come from (a Hugging Face path), when the server says. */
  path?: string
  /** Multi-token-prediction speculative decoding is on for this model. */
  mtp?: boolean
  /** Other ids the server lists for this same model, such as its full path. */
  shadows?: string[]
}

// Name parts that say how a build is packed, not which model it is.
const BUILD_TOKEN =
  /^(?:\d+bits?|mtp|mlx|text|gguf|bf16|fp16|fp8|int[48]|q\d+(?:_[a-z0-9]+)*|dwq|mxfp4|nvfp4)$/i

function nameTokens(id: string): string[] {
  const leaf = id.split('/').pop() ?? id
  return leaf.split(/[-_\s]+/).filter((token) => token && !BUILD_TOKEN.test(token))
}

function displayToken(token: string): string {
  if (/[A-Z]/.test(token)) {
    return token
  }
  // Sizes such as 35b, a3b, 8x7b read as 35B, A3B, 8X7B.
  return /^[a-z]?\d+(?:\.\d+)?(?:x\d+)?[a-z]$/.test(token)
    ? token.toUpperCase()
    : token.charAt(0).toUpperCase() + token.slice(1)
}

/** The shortest name a model goes by, preferring the server's own capitalization. */
function readableName(ids: readonly string[]): string {
  const candidates = ids
    .map(nameTokens)
    .filter((tokens) => tokens.length > 0)
    .sort(
      (a, b) =>
        a.length - b.length || Number(/[A-Z]/.test(b.join(''))) - Number(/[A-Z]/.test(a.join('')))
    )
  return (candidates[0] ?? ids.slice(0, 1)).map(displayToken).join(' ')
}

function baseKey(model: AgentModelRouteLiveModel): string {
  return nameTokens(model.path ?? model.id)
    .join('-')
    .toLowerCase()
}

/** Menu names for a source's models: one readable name per base model, marked (MTP) or (no MTP)
 *  when the base model is served both ways; `overrides` (by id or path) win over the heuristics. */
export function agentModelRouteNames(
  models: readonly AgentModelRouteLiveModel[],
  overrides: Readonly<Record<string, string>> = {}
): Map<string, string> {
  const groups = new Map<string, AgentModelRouteLiveModel[]>()
  for (const model of models) {
    const key = baseKey(model)
    groups.set(key, [...(groups.get(key) ?? []), model])
  }
  const names = new Map<string, string>()
  for (const group of groups.values()) {
    const name = readableName(
      group.flatMap((model) => [model.id, ...(model.path ? [model.path] : [])])
    )
    const servedBothWays = group.some((model) => model.mtp) && group.some((model) => !model.mtp)
    for (const model of group) {
      const marker = model.mtp ? ' (MTP)' : servedBothWays ? ' (no MTP)' : ''
      names.set(model.id, `${name}${marker}`)
    }
  }
  // Two builds the heuristics cannot tell apart keep their ids.
  const counts = new Map<string, number>()
  for (const name of names.values()) {
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  for (const model of models) {
    const ownOverride = (key: string | undefined): string | undefined =>
      key && Object.hasOwn(overrides, key) ? overrides[key] : undefined
    const override = ownOverride(model.id) ?? ownOverride(model.path)
    if (typeof override === 'string' && override.trim()) {
      names.set(model.id, override.trim())
    } else if ((counts.get(names.get(model.id) ?? '') ?? 0) > 1) {
      names.set(model.id, model.id)
    }
  }
  return names
}
