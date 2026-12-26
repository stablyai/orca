import type { Repo } from '../../../../shared/repository/repo-types'

/** An update's `null` clears the field; `undefined` leaves it alone. */
export function withClearableRepoField<Field extends 'ghAccount' | 'agentAccounts'>(
  repo: Repo,
  field: Field,
  value: Repo[Field] | null
): Repo {
  if (value === undefined) {
    return repo
  }
  const next: Repo = { ...repo }
  delete next[field]
  return value === null ? next : { ...next, [field]: value }
}
