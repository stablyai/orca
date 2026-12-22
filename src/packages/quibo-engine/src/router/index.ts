export const TICKET_TYPES = ['bugfix', 'feature', 'chore'] as const
export type TicketType = (typeof TICKET_TYPES)[number]

export const TICKET_SIZES = ['small', 'medium', 'large'] as const
export type TicketSize = (typeof TICKET_SIZES)[number]

export type RouterLayer = 'personal' | 'repo' | 'org'

/** Whatever supplies workflows (the org-config loader or the DB copy) implements this. */
export type WorkflowRegistry = {
  has(name: string): boolean
}

export type RouteRule = {
  layer: RouterLayer
  /** Omitted or empty matches every type except chore, which a rule must name. */
  types?: readonly TicketType[]
  /** Omitted or empty matches every size, including tickets with no size. */
  sizes?: readonly TicketSize[]
  workflow: string
}

export type RouterConfig = {
  rules: readonly RouteRule[]
  /** Overrides the built-in per-type defaults. */
  defaults?: Partial<Record<TicketType, string>>
}

export type RouteInput = { type: TicketType; size?: TicketSize }

export type RouteDecision =
  | {
      kind: 'routed'
      workflow: string
      source: 'rule' | 'default'
      layer: RouterLayer | null
      reason: string
    }
  | { kind: 'unroutable'; reason: string }

export const DEFAULT_WORKFLOWS: Readonly<Record<TicketType, string>> = {
  bugfix: 'bugfix',
  feature: 'feature',
  chore: 'chore'
}

// Personal may add variants ahead of org rules; it never removes the org fallback below them.
const LAYER_PRIORITY: Record<RouterLayer, number> = { personal: 0, repo: 1, org: 2 }

const matches = (rule: RouteRule, input: RouteInput): boolean =>
  (rule.types?.length ? rule.types.includes(input.type) : input.type !== 'chore') &&
  (!rule.sizes?.length || (input.size !== undefined && rule.sizes.includes(input.size)))

/** Pure: same input, config and registry always give the same decision. */
export function routeTicket(
  input: RouteInput,
  config: RouterConfig,
  registry: WorkflowRegistry
): RouteDecision {
  const ordered = config.rules
    .map((rule, index) => ({ rule, index }))
    .sort(
      (a, b) => LAYER_PRIORITY[a.rule.layer] - LAYER_PRIORITY[b.rule.layer] || a.index - b.index
    )

  const missing: string[] = []
  for (const { rule } of ordered) {
    if (!matches(rule, input)) {
      continue
    }
    if (registry.has(rule.workflow)) {
      return {
        kind: 'routed',
        workflow: rule.workflow,
        source: 'rule',
        layer: rule.layer,
        reason: `${rule.layer} rule matched ${input.type}${input.size ? `/${input.size}` : ''}`
      }
    }
    missing.push(rule.workflow)
  }

  const fallback = config.defaults?.[input.type] ?? DEFAULT_WORKFLOWS[input.type]
  if (registry.has(fallback)) {
    return {
      kind: 'routed',
      workflow: fallback,
      source: 'default',
      layer: null,
      reason: `default workflow for ${input.type}`
    }
  }
  const skipped = missing.length ? `; skipped unknown ${[...new Set(missing)].join(', ')}` : ''
  return { kind: 'unroutable', reason: `No workflow ${fallback} for ${input.type}${skipped}` }
}
