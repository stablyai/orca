/** Ephemeral per-project member base branch overrides chosen in the New Workspace composer. */
const overridesByProjectId = new Map<string, Record<string, string>>()

export function getComposerMemberBaseBranches(
  projectId: string | null | undefined
): Record<string, string> | undefined {
  if (!projectId) {
    return undefined
  }
  const entries = overridesByProjectId.get(projectId)
  if (!entries) {
    return undefined
  }
  const cleaned: Record<string, string> = {}
  for (const [memberId, value] of Object.entries(entries)) {
    const trimmed = value.trim()
    if (trimmed) {
      cleaned[memberId] = trimmed
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined
}

export function setComposerMemberBaseBranch(
  projectId: string,
  memberId: string,
  value: string
): void {
  const existing = overridesByProjectId.get(projectId) ?? {}
  const next = { ...existing }
  const trimmed = value.trim()
  if (trimmed) {
    next[memberId] = trimmed
  } else {
    delete next[memberId]
  }
  if (Object.keys(next).length === 0) {
    overridesByProjectId.delete(projectId)
  } else {
    overridesByProjectId.set(projectId, next)
  }
}

export function clearComposerMemberBaseBranches(projectId: string | null | undefined): void {
  if (projectId) {
    overridesByProjectId.delete(projectId)
  }
}
