import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { PropertyRules } from './pull-request-property-edits'

export const labelRules: PropertyRules<HostedReviewLabel> = {
  keyOf: ({ name }) => name,
  isOn: () => true,
  turn: (label, on) => (on ? label : null),
  inUse: new Map()
}

/** The part before the last `::`, as in `priority::low`. */
function scopeOf({ name }: HostedReviewLabel): string | null {
  const end = name.lastIndexOf('::')
  return end > 0 ? name.slice(0, end + 2) : null
}

/** On paid GitLab plans a label replaces the other one of its scope. */
export const gitLabLabelRules: typeof labelRules = {
  ...labelRules,
  slotOf: (label) => scopeOf(label) ?? label.name
}

/** Two labels before the same `::`, such as `priority::low` and `priority::high`. */
export function hasGitLabScopeConflict(labels: readonly HostedReviewLabel[]): boolean {
  const scopes = labels.map(scopeOf).filter((scope) => scope !== null)
  return new Set(scopes).size < scopes.length
}
