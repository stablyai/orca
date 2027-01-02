import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { PropertyRules } from './pull-request-property-edits'

export const labelRules: PropertyRules<HostedReviewLabel> = {
  keyOf: ({ name }) => name,
  isOn: () => true,
  turn: (label, on) => (on ? label : null),
  inUse: new Map()
}

/** Two labels before the same `::`, such as `priority::low` and `priority::high`. */
export function hasGitLabScopeConflict(labels: readonly HostedReviewLabel[]): boolean {
  const scopes = labels.flatMap(({ name }) => {
    const end = name.lastIndexOf('::')
    return end > 0 ? [name.slice(0, end)] : []
  })
  return new Set(scopes).size < scopes.length
}
