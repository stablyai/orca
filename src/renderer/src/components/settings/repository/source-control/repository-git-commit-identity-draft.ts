import type { RepoCommitIdentity } from '@/runtime/source-control/references/repo-commit-identity'

export type CommitIdentityValues = { name: string; email: string }

export function localDraft(identity: RepoCommitIdentity): CommitIdentityValues {
  return { name: identity.local.name ?? '', email: identity.local.email ?? '' }
}

export function normalizedDraft(
  draft: CommitIdentityValues
): CommitIdentityValues | null | 'partial' {
  const name = draft.name.trim()
  const email = draft.email.trim()
  if (!name && !email) {
    return null
  }
  return name && email ? { name, email } : 'partial'
}

export function matchesSavedIdentity(
  identity: RepoCommitIdentity,
  next: CommitIdentityValues | null
): boolean {
  if (next === null) {
    return identity.local.name === null && identity.local.email === null
  }
  return identity.local.name === next.name && identity.local.email === next.email
}
